// Auth service — OTP, email/password (dev), Firebase session exchange, and
// dev-only mock login. Owns role/approval-status normalization rules.
import { randomUUID } from 'node:crypto';
import { verifyPassword } from '../auth/password-credentials.mjs';
import {
  buildDevIdentity, devMarketplaceProduct, DEV_GYM_ID, DEV_OWNER_GYM_ID, DEV_VENDOR_ID,
  DEV_GYM_STAFF_ACL, DEV_VENDOR_STAFF_ROLE, DEV_VENDOR_STAFF_PERMISSIONS,
} from '../shared/dev-login.mjs';
import { normalizeEmail, sameEmail } from '../shared/identifiers.mjs';
import { toSessionUser } from '../shared/session-user.mjs';
import { identityFlag, recordFirebaseEvidenceOn, adminEmailsStrictOn } from '../shared/feature-flags.mjs';
import { mustChangeStartCredential } from '../shared/credential-change.mjs';
import { signInPhotoOrNull } from '../shared/media-src.mjs';

// Built-in fallback super-admin, used only when FITFLEX_ADMIN_EMAILS is unset (audit S4).
const FALLBACK_ADMIN_EMAILS = 'mama27j@gmail.com';
let fallbackWarned = false;
let strictOutsideProdWarned = false;

/**
 * The configured super-admin emails.
 *  - FITFLEX_ADMIN_EMAILS undefined: the built-in fallback address, with a one-time warning in
 *    production; with ADMIN_EMAILS_STRICT on in production, nobody is trusted instead.
 *  - FITFLEX_ADMIN_EMAILS set but blank: nobody is trusted (an operator who cleared it meant it).
 * ADMIN_EMAILS_STRICT on outside production is ignored, with a one-time warning.
 * `env`/`warn` are injectable for specs.
 */
export function resolveAdminEmails(env = process.env, warn = console.warn) {
  const isProd = env.NODE_ENV === 'production';
  const strict = adminEmailsStrictOn(env);
  if (strict && !isProd && !strictOutsideProdWarned) {
    strictOutsideProdWarned = true;
    warn('[auth] ADMIN_EMAILS_STRICT is on but NODE_ENV is not production: the flag has no effect here.');
  }
  if (env.FITFLEX_ADMIN_EMAILS === undefined) {
    if (strict && isProd) return new Set();
    if (!fallbackWarned && isProd) {
      fallbackWarned = true;
      warn('[auth] FITFLEX_ADMIN_EMAILS is not set: the built-in fallback super-admin address is in use. Set it (then ADMIN_EMAILS_STRICT=on) to remove the fallback.');
    }
    return new Set(FALLBACK_ADMIN_EMAILS.split(','));
  }
  return new Set(String(env.FITFLEX_ADMIN_EMAILS).split(',').map(email => email.trim().toLowerCase()).filter(Boolean));
}

/** Spec helper: allow the one-time warning to fire again. */
export function _resetAdminEmailWarning() { fallbackWarned = false; strictOutsideProdWarned = false; }

export function isConfiguredAdminEmail(email) {
  return Boolean(email && resolveAdminEmails().has(String(email).toLowerCase()));
}

export function normalizeRequestedRole(role) {
  if (role === 'admin') return 'admin';
  if (role === 'gym_owner' || role === 'gym_operator') return 'gym_operator';
  if (role === 'trainer') return 'trainer';
  if (role === 'gym_staff') return 'gym_staff';
  if (role === 'vendor') return 'vendor';
  if (role === 'vendor_staff') return 'vendor_staff';
  if (role === 'corporate_hr') return 'corporate_hr';
  // Marathon & running events · S2 (D3): the organizer persona and its staff, the vendor pattern mirrored.
  if (role === 'event_organizer') return 'event_organizer';
  if (role === 'organizer_staff') return 'organizer_staff';
  return 'member';
}

// Staff roles created by another account holder rather than self-registered:
// they sign in with a scrypt-hashed password instead of Firebase.
const SCRYPT_PASSWORD_ROLES = new Set(['vendor_staff', 'corporate_hr']);

export function approvalStatusForRole(role) {
  // Trainers and gym owners are active at once and shown as not verified
  // until their KYC is approved (3 Oct 2026). Vendors still wait for approval.
  return role === 'vendor' ? 'pending_approval' : 'approved';
}

// Clients that understand persons and personas identify themselves with this
// header (decision C3b). Everyone else keeps legacy session behaviour.
export const IDENTITY_V2_CLIENT = 'identity-v2';

// Personas a signed-in person may add for themselves (I3). Staff, HR and
// admin roles are organisation or platform roles and are never self-added.
export const ADDABLE_PERSONA_TYPES = ['member', 'trainer', 'gym_operator', 'vendor'];

/**
 * Which profiles a sign-in chooses from. The one used last is opened, unless it
 * is still waiting for approval and the person has another role that is ready
 * to use: then they land in that one (decision 9 Oct 2026), so a member who
 * applied as a vendor is not sent to a "waiting" page every time. They can
 * still switch to the pending role from the app.
 */
export function openingPool(usable, lastId) {
  const last = usable.find(p => p.id === lastId);
  if (last?.approvalStatus === 'pending_approval') {
    const ready = usable.filter(p => p.approvalStatus !== 'pending_approval');
    if (ready.length) return { pool: ready, last: null, switchedAway: true };
  }
  return { pool: usable, last, switchedAway: false };
}

export function createAuthService({
  users, gyms, subscriptions, trainers, otps, products,
  signJwt, verifyFirebaseIdToken, publicUserId, gymService, trainerService,
  identityLink = null, auditLog = null, orgMemberships = null,
  // Phase B · B5a: async (user) => { organizationUser, organizationRoles,
  // organizationIds } | null — what a sign-in tells the portal about a company
  // HR login (b2bService.organizationSessionMarks; null unless ORG_ONLY_SPONSORS).
  organizationMarks = null,
  // Partner DOB security review M1: ({ user }) → null | { error: 'partner_under_18', status: 400 }.
  // A person whose stored date of birth is under 18 may not add a trainer or gym-owner role.
  partnerAgeGuard = async () => null,
  // True while FitFlex can send email codes (GET /auth/options emailCodes).
  emailCodes = () => false,
}) {
  /**
   * A trainer is "onboarded" once they have a trainer profile. Since 3 Oct 2026
   * a new trainer is approved at once, so the app can no longer tell a trainer
   * who still has to register from one who has: it reads onboardingCompleted.
   * Mark it true when the profile exists (or an admin-made one can be claimed
   * by this email); a trainer without a profile stays false and is taken
   * through registration. Never blocks a sign-in.
   */
  async function settleTrainerOnboarding(user) {
    if (!user || user.userType !== 'trainer' || user.onboardingCompleted || !trainerService?.claimProfileForUser) return user;
    try {
      const profile = await trainerService.claimProfileForUser({ userId: user.id, email: user.email });
      if (!profile) return user;
      return (await users.updateByIdAsync(user.id, { onboardingCompleted: true, updatedAt: new Date().toISOString() })) || { ...user, onboardingCompleted: true };
    } catch (err) {
      console.warn('[auth] trainer onboarding check skipped:', err?.message);
      return user;
    }
  }

  /**
   * A Firebase sign-in from before this profile's sessions were ended (a portal
   * admin changed their start password): a saved ID token, or one refreshed
   * from it, keeps the original auth_time and must not open a new session.
   * Without auth_time it is refused too (fail closed); real Firebase tokens
   * always carry it.
   */
  function firebaseSignInEnded(row, fb) {
    if (!row?.sessionsValidAfter) return false;
    const cutOff = +new Date(row.sessionsValidAfter);
    if (!Number.isFinite(cutOff)) return false;
    return !Number.isFinite(fb?.authTime) || fb.authTime * 1000 < cutOff;
  }

  /**
   * Anyone can make a Firebase account for an email that is not theirs. If the
   * real owner later proves that email with a FitFlex code and sets a PIN, the
   * Firebase password made earlier must not keep opening their account. So for
   * a person who keeps a FitFlex PIN, a Firebase sign-in counts only once
   * Firebase has verified its email (and, for a password, when it is an email
   * this person has proved). The apps already answer this error by sending
   * Firebase's verification link, which only the owner of the email can open.
   */
  async function firebaseEmailUnproved(row, fb, { emailVerified, fbEmail }) {
    if (!identityLink || !emailCodes() || !row.personId || !fbEmail) return false;
    if (!(await identityLink.keepsPin(row.personId))) return false;
    if (!emailVerified) return true;
    return fb.signInProvider === 'password' && !(await identityLink.hasProvedEmail(row.personId, fbEmail));
  }

  /** JWT claims for a persona row. `sub` stays the persona (User) id. */
  function sessionClaims(user) {
    return {
      sub: user.id,
      userType: user.userType,
      email: user.email,
      gymId: user.gymId,
      portalUser: user.portalUser || false,
      aclPermissions: user.aclPermissions || [],
      vendorId: user.vendorId,
      vendorRole: user.vendorRole,
      vendorPermissions: user.vendorPermissions || [],
      corporateId: user.corporateId,
      // Events · S2: the organizer copy (authoritative role is EventOrganizerStaff, read by events-authz).
      organizerId: user.organizerId,
      organizerRole: user.organizerRole,
      // Identity V2 · I2 (C3a): the Person rides along; nothing reads it as `sub`.
      ...(identityFlag('V2_PERSONAS') && user.personId ? { pid: user.personId, ver: 2 } : {}),
      // A portal admin still on the start password another admin chose (2026-10-19),
      // or gym staff still on the PIN their owner chose (B3a, behind
      // STAFF_PIN_CHANGE_REQUIRED): every route but the change one refuses this session.
      ...(mustChangeStartCredential(user) ? { pwc: true } : {}),
    };
  }

  /**
   * A session for a profile that just proved who it is some other way (the
   * forced start-password change): the same shape as a sign-in.
   */
  function sessionFor(user) {
    return { token: signJwt(sessionClaims(user)), user: toSessionUser(user), pendingApproval: user.approvalStatus === 'pending_approval' };
  }

  /** Person + personas payload for Identity V2 clients. */
  async function personaPayload(user, extra = {}) {
    const [person, personas] = await Promise.all([
      identityLink.personOf(user.personId), identityLink.personasOf(user.personId),
    ]);
    const held = new Set(personas.map(p => p.userType));
    return {
      person: person ? { id: person.id, status: person.status } : null,
      personas,
      activePersonaId: user.id,
      // I3: what this person could still add; empty while V2_ADD_PERSONA is off.
      addablePersonaTypes: identityFlag('V2_ADD_PERSONA')
        ? ADDABLE_PERSONA_TYPES.filter(t => !held.has(t)) : [],
      ...extra,
    };
  }
  /**
   * Identity V2 · I7a: a session for a Person who has just proved who they are
   * without Firebase (number or email + PIN). Opens the persona they used
   * last; otherwise their only working profile, or asks when it is ambiguous.
   */
  async function sessionForPerson(personId) {
    if (!identityLink) return { error: 'not_found', status: 404 };
    const [person, personas] = await Promise.all([identityLink.personOf(personId), identityLink.personasOf(personId)]);
    if (person?.status !== 'active') return { error: 'person_not_active', status: 403 };
    const usable = personas.filter(p => !p.portalOnly && p.accountStatus !== 'suspended' && p.approvalStatus !== 'rejected');
    if (!usable.length) {
      // Vendor tools · S2 (Q-2): a person whose only profile is vendor staff that the vendor turned off
      // is told so, instead of being sent to onboarding as if they had no business at all.
      // UAT D3: the same for a vendor (business owner) whose account FitFlex suspended: 403 account_suspended.
      // Reached only after the person proved who they are (PIN checked), so it tells a stranger nothing.
      if (personas.some(p => p.userType === 'vendor' && p.accountStatus === 'suspended')) return { error: 'account_suspended', status: 403 };
      if (personas.some(p => p.userType === 'vendor_staff' && p.accountStatus === 'suspended')) return { error: 'vendor_staff_inactive', status: 403 };
      return { error: 'no_profile', status: 409 };
    }
    const { pool, last } = openingPool(usable, person.lastPersonaId);
    const operational = pool.filter(p => p.userType !== 'member');
    const chosen = last || (operational.length === 1 ? operational[0] : pool[0]);
    const found = await users.findByIdAsync(chosen.id);
    if (!found) return { error: 'no_profile', status: 409 };
    const user = await settleTrainerOnboarding(found);
    await identityLink.rememberPersona(personId, user.id);
    return {
      token: signJwt(sessionClaims(user)), user: toSessionUser(user),
      pendingApproval: user.approvalStatus === 'pending_approval',
      ...(await personaPayload(user, { personaChoiceRequired: !last && operational.length > 1 })),
    };
  }

  async function requestOtp({ phone, userType = 'member' }) {
    if (!phone) return { error: 'phone_required', status: 400 };
    if (!['member', 'trainer', 'gym_operator', 'vendor', 'admin'].includes(userType)) {
      return { error: 'invalid_userType', status: 400 };
    }
    const code = String(Math.floor(100000 + Math.random() * 900000));
    await otps.upsertAsync(o => o.phone === phone, { phone, code, userType, expiresAt: Date.now() + 5 * 60_000 });
    const isProd = process.env.NODE_ENV === 'production';
    return {
      ok: true,
      ...(isProd ? {} : { devOtp: code }),
      message: isProd ? 'OTP sent via SMS' : 'OTP sent (dev mode returns code in payload)',
    };
  }

  async function verifyOtp({ phone, code }) {
    // otps is a primed collection: requestOtp updates the in-memory cache and awaits the
    // PG write, so this cached read always sees the latest code.
    const otp = otps.find(o => o.phone === phone);
    if (!otp || otp.code !== code) return { error: 'invalid_otp', status: 401 };
    if (Date.now() > otp.expiresAt) return { error: 'otp_expired', status: 401 };

    let user = await users.findAsync(u => u.phone === phone && u.userType === otp.userType);
    if (!user) {
      user = {
        id: `usr_${randomUUID().slice(0, 8)}`,
        phone, userType: otp.userType, createdAt: new Date().toISOString()
      };
      await users.upsertAsync(u => u.id === user.id, user);
    }
    await otps.upsertAsync(o => o.phone === phone, { ...otp, code: null });
    const token = signJwt({ sub: user.id, userType: user.userType, phone: user.phone, ...(mustChangeStartCredential(user) ? { pwc: true } : {}) });
    return { token, user: toSessionUser(user) };
  }

  async function login({ email, password, requestedRole }) {
    if (!email || !password) return { error: 'email_and_password_required', status: 400 };
    const role = requestedRole ? normalizeRequestedRole(requestedRole) : null;
    const matches = await users.filterAsync(u => sameEmail(u.email, email));
    const user = role
      ? matches.find(u => u.userType === role) ||
        (role === 'vendor' ? matches.find(u => u.userType === 'vendor_staff') : null)
      : matches[0];
    if (!user) return { error: 'invalid_credentials', status: 401 };
    if (!role && matches.length > 1) {
      return {
        error: 'profile_role_required',
        status: 409,
        availableRoles: [...new Set(matches.map(u => u.userType))],
      };
    }
    if (user.accountStatus === 'suspended') return { error: 'account_suspended', status: 403 };
    // Portal users authenticate via Firebase client SDK (email/password) then hit /auth/firebase/session.
    // This path handles dev-mode demo passwords only.
    if (process.env.NODE_ENV === 'production' && !SCRYPT_PASSWORD_ROLES.has(user.userType)) {
      return { error: 'use_firebase_email_password_sign_in', status: 403 };
    }
    // Hashes are scrypt; `demo:<plaintext>` survives only on rows written
    // before the rehash migration and is accepted for the dev-only roles.
    const storedHash = String(user.passwordHash || '');
    const validPassword = storedHash.startsWith('scrypt:')
      ? await verifyPassword(password, storedHash)
      : !SCRYPT_PASSWORD_ROLES.has(user.userType) && storedHash === `demo:${password}`;
    if (!validPassword) return { error: 'invalid_credentials', status: 401 };
    const token = signJwt(sessionClaims(user));
    return { token, user: toSessionUser(user) };
  }

  async function firebaseSession({ idToken, requestedRole, client = null, existingOnly = false }) {
    const fb = await verifyFirebaseIdToken(idToken);
    if (!fb) return { error: 'invalid_firebase_token', status: 401 };

    // Sign-in deliberately omits requestedRole so an existing account's role
    // is resolved from FitFlex. Sign-up supplies it from the dedicated role
    // choice page. Keep member as the legacy default for a new identity.
    const hasRequestedRole = requestedRole != null && String(requestedRole).trim() !== '';
    const selfRole = hasRequestedRole ? normalizeRequestedRole(requestedRole) : null;
    const fbEmail = normalizeEmail(fb.email);
    // An email proves who someone is only once Firebase has verified it.
    // Unverified, it can still reach rows already tied to this Firebase uid,
    // but it must never claim a row that some other account (or nobody) owns.
    const emailVerified = Boolean(fbEmail && fb.emailVerified);
    const isAdminEmail = emailVerified && isConfiguredAdminEmail(fbEmail);
    const candidates = await users.filterAsync(
      u => u.firebaseUid === fb.uid || Boolean(fbEmail && sameEmail(u.email, fbEmail)),
    );
    const uidMatches = candidates.filter(u => u.firebaseUid === fb.uid);
    const emailOnlyMatches = candidates.filter(u => u.firebaseUid !== fb.uid);
    const requestedUserType = isAdminEmail ? 'admin' : selfRole;

    // Security fix (20 Oct 2026): a row reached only through its User.email,
    // which anyone can type in, is someone else's unless it is genuinely
    // unclaimed (an organisation-made profile nobody has signed into: O7) or
    // its Person already holds this email verified. Every other email-only
    // row is ignored, even when Firebase verified the email. The configured
    // admin email keeps reaching admin rows. Without identity tables, none.
    const trust = identityLink && emailOnlyMatches.length
      ? await identityLink.emailOnlyTrust({ rows: emailOnlyMatches, email: fbEmail, uid: fb.uid })
      : new Map();
    const unclaimedEmailOnly = emailOnlyMatches.filter(u => trust.get(u.id)?.unclaimed);
    const trustedEmailOnly = new Set(emailOnlyMatches
      .filter(u => trust.get(u.id)?.trusted || (isAdminEmail && u.userType === 'admin'))
      .map(u => u.id));

    if (!emailVerified && unclaimedEmailOnly.length) {
      // Would an email match pick an unclaimed row this uid does not own?
      const claimsEmailOnlyRow = requestedUserType
        ? !uidMatches.some(u => u.userType === requestedUserType)
          && unclaimedEmailOnly.some(u => u.userType === requestedUserType)
        : uidMatches.length === 0;
      if (claimsEmailOnlyRow) return { error: 'email_verification_required', status: 409 };
    }
    // Rows this uid already owns come first: the table scan has no ORDER BY, and every `find` and `[0]` below must
    // reach the uid's own row before an unclaimed email-only row of the same type (which it would claim, colliding
    // with the row it already owns on (firebaseUid, userType)).
    const identityMatches = (emailVerified
      ? candidates.filter(u => u.firebaseUid === fb.uid || trustedEmailOnly.has(u.id))
      : uidMatches
    ).sort((a, b) => Number(b.firebaseUid === fb.uid) - Number(a.firebaseUid === fb.uid));
    // Rows holding this email that this sign-in ignores: a new or updated row
    // must not collide with them on the (email, userType) index.
    const ignoredEmailRows = candidates.filter(u => u.firebaseUid !== fb.uid
      && !identityMatches.includes(u) && sameEmail(u.email, fbEmail));
    const v2Client = client === IDENTITY_V2_CLIENT && identityFlag('V2_PERSONAS') && Boolean(identityLink);
    const operationalMatches = identityMatches.filter(u => u.userType !== 'member');
    let user = requestedUserType
      ? identityMatches.find(u => u.userType === requestedUserType)
      : operationalMatches.length === 1
        ? operationalMatches[0]
        : identityMatches[0];

    // Old app versions could create a member row before an owner, trainer, or
    // vendor registration completed. Prefer that single operational profile
    // on later sign-ins. Only ask for a role when multiple non-member profiles
    // remain genuinely ambiguous.
    // Identity V2 clients get their personas and choose instead (C3b).
    if (!v2Client && !hasRequestedRole && !isAdminEmail && operationalMatches.length > 1) {
      return {
        error: 'profile_role_required',
        status: 409,
        availableRoles: [...new Set(identityMatches.map(u => u.userType))],
      };
    }

    if (user) {
      if (firebaseSignInEnded(user, fb)) return { error: 'session_ended', status: 401 };
      if (await firebaseEmailUnproved(user, fb, { emailVerified, fbEmail })) return { error: 'email_verification_required', status: 409 };
      // Existing user: NEVER change their stored userType via this endpoint.
      // Only exception: configured admin email always stays admin.
      // A row with no email takes this one, unless another row of its role
      // already holds it (the unique index would refuse the whole sign-in).
      const emailHeldElsewhere = ignoredEmailRows.some(u => u.userType === user.userType && u.id !== user.id);
      const patch = {
        firebaseUid: user.firebaseUid || fb.uid,
        email: user.email || (emailHeldElsewhere ? null : fbEmail),
        displayName: fb.name || user.displayName,
        // Sign-in provider photo: only from an allowed host, else dropped (security fix 2026-10-28).
        photoUrl: signInPhotoOrNull(fb.picture) || user.photoUrl,
        accountStatus: user.accountStatus || 'active',
        onboardingCompleted: user.onboardingCompleted || false,
        approvalStatus: user.approvalStatus || 'approved',
        ...(isAdminEmail ? { userType: 'admin' } : {})
      };
      user = await users.upsertAsync(u => u.id === user.id, { ...user, ...patch, updatedAt: new Date().toISOString() });
    } else {
      // A sign-in that must never register anyone (the portal has no
      // self-registration): no profile of that role means no session.
      if (existingOnly) return { error: 'profile_not_found', status: 404 };
      const newUserRole = selfRole || 'member';
      // New user: only allow creation if NOT requesting admin.
      if (newUserRole === 'admin' && !isAdminEmail) return { error: 'admin_self_registration_not_allowed', status: 403 };
      // Gym staff (receptionists etc.) must be pre-created by their gym owner.
      if (newUserRole === 'gym_staff') return { error: 'gym_staff_self_registration_not_allowed', status: 403 };
      // Events · S2: an organizer persona comes from POST /me/organizer (under the caller's Person);
      // organizer staff only ever arrive through a staff invitation.
      if (newUserRole === 'event_organizer' || newUserRole === 'organizer_staff') return { error: 'organizer_self_registration_not_allowed', status: 403 };
      const row = {
        id: `usr_${randomUUID().slice(0, 8)}`,
        firebaseUid: fb.uid,
        email: fbEmail,
        displayName: fb.name,
        photoUrl: signInPhotoOrNull(fb.picture),
        userType: isAdminEmail ? 'admin' : newUserRole,
        approvalStatus: isAdminEmail ? 'approved' : approvalStatusForRole(newUserRole),
        accountStatus: 'active',
        onboardingCompleted: false,
        createdAt: new Date().toISOString()
      };
      // Other rows of this role holding the email, which this sign-in ignored.
      // They are never changed (D-5 as revised 22 Oct 2026): the new row goes
      // in without the email, so the (email, userType) index can't refuse it.
      const holders = fbEmail ? ignoredEmailRows.filter(u => u.userType === row.userType) : [];
      user = await users.upsertAsync(u => u.id === row.id, holders.length ? { ...row, email: null } : row);
      if (holders.length && emailVerified && identityLink) {
        // Recorded for review only; never blocks the sign-in.
        try {
          await identityLink.recordEmailCollision({ newUserId: user.id, email: fbEmail, heldUserIds: holders.map(u => u.id) });
        } catch (err) {
          console.warn('[auth] email collision not recorded:', err?.message);
        }
      }
    }

    // Identity V2 · I2: link this person's personas on verified evidence only.
    // Linking must never block a sign-in, so a failure is logged and skipped.
    //
    // With V2_LINKING off and IDENTITY_RECORD_FIREBASE_EVIDENCE on, only RECORD
    // what this sign-in proved (uid, verified email, Firebase phone) on the
    // person, without moving any persona (attachOnly), and only when the row
    // this sign-in resolved to belongs to this Firebase account. A row reached
    // through its User.email (which anyone can type in) but owned by another
    // Firebase account must never receive this account's uid or email.
    if (identityLink) {
      const linking = identityFlag('V2_LINKING');
      const recordOnly = !linking && recordFirebaseEvidenceOn() && user.firebaseUid === fb.uid;
      if (linking || recordOnly) {
        try {
          await identityLink.linkOnVerifiedSignIn({
            anchorUserId: user.id, uid: fb.uid,
            email: emailVerified ? fbEmail : null,
            phone: fb.phoneNumber || null,
            provider: fb.signInProvider || null,
            attachOnly: !linking,
          });
          if (linking) user = (await users.findByIdAsync(user.id)) || user;
        } catch (err) {
          console.warn('[identity] linking skipped:', err?.message);
        }
      }
    }

    let personaChoiceRequired = false;
    if (v2Client && user.personId && !requestedUserType) {
      // Restore the persona used last; otherwise ask when it's genuinely ambiguous.
      const [person, personas] = await Promise.all([
        identityLink.personOf(user.personId), identityLink.personasOf(user.personId),
      ]);
      const usable = personas.filter(p => !p.portalOnly && p.accountStatus !== 'suspended' && p.approvalStatus !== 'rejected');
      const { pool, last, switchedAway } = openingPool(usable, person?.lastPersonaId);
      if (last && last.id !== user.id) user = (await users.findByIdAsync(last.id)) || user;
      if (switchedAway) {
        // The role used last is still waiting for approval: open one that is ready.
        const ready = pool.filter(p => p.userType !== 'member');
        const pick = ready.length === 1 ? ready[0] : pool[0];
        if (pick.id !== user.id) user = (await users.findByIdAsync(pick.id)) || user;
      }
      personaChoiceRequired = !last && pool.filter(p => p.userType !== 'member').length > 1;
    }

    // Block portal-only staff from logging in via the app's Firebase session
    if (user.portalUser === true && requestedRole !== 'admin') return { error: 'portal_user_app_access_denied', status: 403 };
    if (user.accountStatus === 'suspended') return { error: 'account_suspended', status: 403 };
    if (user.approvalStatus === 'rejected') return { error: 'profile_rejected', status: 403, approvalNote: user.approvalNote || null };
    // Again for the profile finally opened (a V2 client may land on another persona).
    if (firebaseSignInEnded(user, fb)) return { error: 'session_ended', status: 401 };

    user = await settleTrainerOnboarding(user);
    const token = signJwt(sessionClaims(user));
    const session = { token, user: toSessionUser(user), pendingApproval: user.approvalStatus === 'pending_approval' };
    if (!v2Client) return session;
    await identityLink.rememberPersona(user.personId, user.id);
    return { ...session, ...(await personaPayload(user, { personaChoiceRequired })) };
  }

  async function devLogin({ role }) {
    if (process.env.NODE_ENV === 'production') return { error: 'dev_login_disabled_in_production', status: 403 };
    const identity = buildDevIdentity(role);
    if (!identity) return { error: 'invalid_role', status: 400, allowed: ['member', 'trainer', 'owner', 'vendor', 'gym_staff', 'vendor_staff'] };

    const now = new Date();
    const nowIso = now.toISOString();

    // Shared demo gym (used for member browsing + trainer linkage).
    await gyms.upsertAsync(g => g.id === DEV_GYM_ID, gymService.normalizeGymPayload({
      id: DEV_GYM_ID,
      name: 'Iron Paradise (Dev)',
      tier: 'standard',
      location: 'Masaki, Dar es Salaam',
      perVisitRate: 5000,
      status: 'active',
      images: [
        'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=800',
        'https://images.unsplash.com/photo-1571902943202-507ec2618e8f?w=800',
      ],
      amenities: ['dry sauna', 'lockers', 'showers', 'wifi'],
      equipment: ['treadmills', 'squat racks', 'dumbbell racks'],
    }, {}));

    const devOwnerGym = () => gyms.upsertAsync(g => g.id === DEV_OWNER_GYM_ID, gymService.normalizeGymPayload({
      id: DEV_OWNER_GYM_ID,
      name: 'Dev Owner Gym',
      tier: 'standard',
      location: 'Mikocheni, Dar es Salaam',
      perVisitRate: 5000,
      status: 'active',
      images: ['https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=800'],
      amenities: ['lockers', 'showers'],
    }, {}));
    const vendorIdentity = buildDevIdentity('vendor');
    const devVendor = () => users.upsertAsync(u => u.id === DEV_VENDOR_ID, {
      id: DEV_VENDOR_ID, userType: 'vendor', email: vendorIdentity.email, phone: vendorIdentity.phone,
      displayName: vendorIdentity.displayName, accountStatus: 'active', approvalStatus: 'approved',
      onboardingCompleted: true,
      vendorProfile: {
        vendorId: DEV_VENDOR_ID,
        businessName: 'FitFlex Performance Store',
        logo: 'https://images.unsplash.com/photo-1534438327276-14e5300c3a48?w=300',
        banner: 'https://images.unsplash.com/photo-1599058917212-d750089bc07e?w=900',
        description: 'Trusted fitness equipment and nutrition in Tanzania.',
        businessCategory: 'Fitness equipment',
        contactNumber: vendorIdentity.phone,
        email: vendorIdentity.email,
        address: 'Masaki, Dar es Salaam',
        deliveryRegions: ['Dar es Salaam', 'Arusha'],
        businessHours: { summary: 'Mon-Sat 08:00-18:00' },
        settlementAccount: { provider: 'M-Pesa', account: vendorIdentity.phone },
        status: 'published',
        updatedAt: nowIso,
      },
      createdAt: nowIso, updatedAt: nowIso,
    });

    let user;
    if (identity.userType === 'gym_operator') {
      await devOwnerGym();
      user = await users.upsertAsync(u => u.id === identity.id, {
        id: identity.id, userType: 'gym_operator', email: identity.email, phone: identity.phone,
        displayName: identity.displayName, accountStatus: 'active', approvalStatus: 'approved',
        onboardingCompleted: true, gymId: DEV_OWNER_GYM_ID, gymIds: [DEV_OWNER_GYM_ID],
        createdAt: nowIso, updatedAt: nowIso,
      });
    } else if (identity.userType === 'trainer') {
      user = await users.upsertAsync(u => u.id === identity.id, {
        id: identity.id, userType: 'trainer', email: identity.email, phone: identity.phone,
        displayName: identity.displayName, accountStatus: 'active', approvalStatus: 'approved',
        onboardingCompleted: true, createdAt: nowIso, updatedAt: nowIso,
      });
      await trainers.upsertAsync(t => t.id === 'trn_dev', trainerService.normalizeTrainerPayload({
        id: 'trn_dev', userId: identity.id, email: identity.email, displayName: identity.displayName,
        photoUrl: 'https://images.unsplash.com/photo-1567013127542-490d757e51fc?w=400',
        gender: 'female', specialties: ['strength', 'mobility'], bio: 'Dev trainer profile.',
        hourlyRateTzs: 20000, experienceYears: 5, gymIds: [DEV_GYM_ID],
        availability: [
          'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
        ].map(day => ({ day, gymId: DEV_GYM_ID, slots: ['09:00', '10:00'] })),
        status: 'active', approvalStatus: 'approved',
      }, {}));
    } else if (identity.userType === 'vendor') {
      user = await devVendor();
      if (products) {
        await products.upsertAsync(p => p.id === 'prd_dev_marketplace', devMarketplaceProduct(identity.id, nowIso));
      }
    } else if (identity.userType === 'gym_staff') {
      // Staff of the dev owner's gym with some scopes only (as an owner would add them).
      await devOwnerGym();
      user = await users.upsertAsync(u => u.id === identity.id, {
        id: identity.id, userType: 'gym_staff', email: identity.email, phone: identity.phone,
        displayName: identity.displayName, accountStatus: 'active', approvalStatus: 'approved',
        portalUser: false, aclPermissions: [...DEV_GYM_STAFF_ACL],
        gymIds: [DEV_OWNER_GYM_ID], gymId: DEV_OWNER_GYM_ID,
        onboardingCompleted: true, createdAt: nowIso, updatedAt: nowIso,
      });
    } else if (identity.userType === 'vendor_staff') {
      // Staff of the dev vendor: an orders manager (as the vendor would add them).
      await devVendor();
      user = await users.upsertAsync(u => u.id === identity.id, {
        id: identity.id, userType: 'vendor_staff', vendorId: DEV_VENDOR_ID,
        email: identity.email, phone: identity.phone, displayName: identity.displayName,
        vendorRole: DEV_VENDOR_STAFF_ROLE, vendorPermissions: [...DEV_VENDOR_STAFF_PERMISSIONS],
        accountStatus: 'active', approvalStatus: 'approved',
        onboardingCompleted: true, createdAt: nowIso, updatedAt: nowIso,
      });
    } else {
      user = await users.upsertAsync(u => u.id === identity.id, {
        id: identity.id, userType: 'member', email: identity.email, phone: identity.phone,
        displayName: identity.displayName, accountStatus: 'active', approvalStatus: 'approved',
        onboardingCompleted: true, createdAt: nowIso, updatedAt: nowIso,
      });
      // Active premium subscription so QR + check-in journeys work end-to-end.
      const renewsAt = new Date(+now + 30 * 86_400_000).toISOString();
      await subscriptions.upsertAsync(s => s.id === 'sub_dev_member', {
        id: 'sub_dev_member', memberId: identity.id, type: 'platform_pass', tier: 'premium',
        status: 'active', startedAt: nowIso, cycleStartedAt: nowIso, renewsAt, expiresAt: renewsAt,
        paymentRef: 'DEV_MOCK',
      });
    }

    // Staff need their scopes / vendorId in the token, as a real sign-in gives them.
    const staff = user.userType === 'gym_staff' || user.userType === 'vendor_staff';
    const token = signJwt(staff ? sessionClaims(user) : { sub: user.id, userType: user.userType, email: user.email, gymId: user.gymId });
    console.log(`[dev-login] minted session for ${user.userType} (${user.id})`);
    const devPubId = await publicUserId(user);
    return { token, user: { ...toSessionUser(user), publicId: devPubId, userCode: devPubId }, pendingApproval: false };
  }

  /** Identity V2 · I2: the caller's Person and personas. */
  async function myPersonas({ claims }) {
    if (!identityFlag('V2_PERSONAS') || !identityLink) return { error: 'not_found', status: 404 };
    const user = await users.findByIdAsync(claims.sub);
    if (!user?.personId) return { error: 'user_not_found', status: 404 };
    return personaPayload(user);
  }

  /**
   * Identity V2 · I2: mint a session for another persona of the same Person.
   * No Firebase round trip; the target must be one of the caller's own live,
   * usable personas.
   */
  async function switchPersona({ claims, personaId }) {
    if (!identityFlag('V2_PERSONAS') || !identityLink) return { error: 'not_found', status: 404 };
    if (!personaId) return { error: 'personaId_required', status: 400 };
    const caller = await users.findByIdAsync(claims.sub);
    if (!caller?.personId) return { error: 'user_not_found', status: 404 };
    const target = await users.findByIdAsync(personaId);
    // Same answer whether the persona doesn't exist or belongs to someone else.
    if (!target || target.personId !== caller.personId || target.accountStatus === 'closed') {
      return { error: 'persona_not_found', status: 404 };
    }
    const person = await identityLink.personOf(caller.personId);
    if (person?.status !== 'active') return { error: 'person_not_active', status: 403 };
    if (target.portalUser === true || target.userType === 'admin') return { error: 'portal_persona_not_switchable', status: 403 };
    if (target.accountStatus === 'suspended') return { error: 'account_suspended', status: 403 };
    if (target.approvalStatus === 'rejected') return { error: 'profile_rejected', status: 403, approvalNote: target.approvalNote || null };
    const settled = await settleTrainerOnboarding(target);
    await identityLink.rememberPersona(settled.personId, settled.id);
    return {
      token: signJwt(sessionClaims(settled)),
      user: toSessionUser(settled),
      pendingApproval: settled.approvalStatus === 'pending_approval',
      ...(await personaPayload(settled)),
    };
  }

  /**
   * Identity V2 · I3: add a persona to the caller's own Person. No second
   * Person, no second Firebase account, no duplicated identifiers: the new
   * User row is created under the caller's personId and goes through the
   * role's normal onboarding and approval. Idempotent per type.
   */
  async function addPersona({ claims, userType }) {
    if (!identityFlag('V2_ADD_PERSONA') || !identityLink) return { error: 'not_found', status: 404 };
    const type = userType === 'gym_owner' ? 'gym_operator' : userType;
    if (!ADDABLE_PERSONA_TYPES.includes(type)) {
      return { error: 'persona_type_not_allowed', status: 400, allowed: ADDABLE_PERSONA_TYPES };
    }
    const caller = await users.findByIdAsync(claims.sub);
    if (!caller?.personId) return { error: 'user_not_found', status: 404 };
    const person = await identityLink.personOf(caller.personId);
    if (person?.status !== 'active') return { error: 'person_not_active', status: 403 };

    const existing = (await identityLink.personasOf(caller.personId)).find(p => p.userType === type);
    if (existing) return { created: false, persona: existing, ...(await personaPayload(caller)) };
    if (type === 'trainer' || type === 'gym_operator') {
      const refused = await partnerAgeGuard({ user: caller });
      if (refused) return refused;
    }

    const result = await identityLink.createPersona({
      person, source: caller, userType: type, approvalStatus: approvalStatusForRole(type),
    });
    if (result.error) {
      // Another profile of this role already uses the email (for example one a
      // gym created); verifying the email at sign-in links it instead.
      return { error: 'persona_identifier_in_use', status: 409 };
    }
    if (auditLog) {
      await auditLog.insertAsync({
        id: randomUUID(), at: new Date().toISOString(), actor: caller.id, action: 'persona_added',
        target: result.row.id, before: null, after: { personId: caller.personId, userType: type },
      });
    }
    const payload = await personaPayload(caller);
    return { created: true, persona: payload.personas.find(p => p.id === result.row.id), ...payload };
  }

  /**
   * Identity V2 · I4: every organisation relationship of the caller's Person
   * (gyms and vendors from OrgMembership, corporate from the B2B tables).
   */
  async function myMemberships({ claims, includeEnded = false }) {
    if (!identityFlag('V2_ORG_WRITE') || !orgMemberships) return { error: 'not_found', status: 404 };
    const user = await users.findByIdAsync(claims.sub);
    if (!user?.personId) return { error: 'user_not_found', status: 404 };
    return { memberships: await orgMemberships.membershipsOfPerson(user.personId, { includeEnded }) };
  }

  /**
   * B5a: add the organisation marks to a session's `user` (never to the JWT:
   * organisation access is still decided per request). A lookup failure only
   * leaves the marks out; it never blocks a sign-in.
   */
  async function withOrganizationMarks(result) {
    if (!organizationMarks || !result?.token || !result.user) return result;
    let marks = null;
    try {
      marks = await organizationMarks(result.user);
    } catch (err) {
      console.warn('[auth] organisation marks skipped:', err?.message);
    }
    return marks ? { ...result, user: { ...result.user, ...marks } } : result;
  }
  const marking = fn => async (...args) => withOrganizationMarks(await fn(...args));

  return {
    requestOtp, verifyOtp, devLogin, myPersonas, addPersona, myMemberships, sessionFor,
    login: marking(login),
    firebaseSession: marking(firebaseSession),
    switchPersona: marking(switchPersona),
    sessionForPerson: marking(sessionForPerson),
  };
}
