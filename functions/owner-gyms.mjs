// Owner/operator gym management REST surface.
import '../src/bootstrap/init.mjs';
import { requireAuth } from '../src/auth/jwt.mjs';
import { requireGymAccess, effectiveOperator } from '../src/auth/org-authz.mjs';
import { operatorGymIds } from '../src/shared/operator-gym-selection.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { withoutDirectoryFields } from '../src/shared/gym-state.mjs';
import { identityFlag, checkinVisitorNamesOn, partnerDobRequiredOn } from '../src/shared/feature-flags.mjs';
import { visitorName } from '../src/shared/visitor-name.mjs';
import { ownerGymService, resolveRequestUser, publicUserId, checkins, users, trainers, usernameService, personalDetailsService } from '../src/bootstrap/services.mjs';

const created = new Date().toISOString();
// An error body; a refused photo also says which field and why (or the cap / when to retry).
const MEDIA_ERRORS = new Set(['invalid_media_src', 'too_many_images', 'rate_limited']);
const MEDIA_ERROR_KEYS = ['field', 'index', 'reason', 'gymIndex', 'max', 'retryAfterSeconds'];
const errorBody = result => ({
  error: result.error,
  ...(MEDIA_ERRORS.has(result.error) ? Object.fromEntries(MEDIA_ERROR_KEYS.filter(k => result[k] !== undefined).map(k => [k, result[k]])) : {}),
});

export const gymOwnerRegister = {
  created, method: 'post', path: '/gym-owner/register',
  description: 'Gym Owner: self-register with gym details. Creates one or more gyms and assigns to owner. Optional dateOfBirth ("YYYY-MM-DD") and gender (male | female | other; null or "" = prefer not to say): with PARTNER_DOB_REQUIRED on they are checked like PUT /me/personal-details (400 { error: "invalid_field", field: "dateOfBirth" | "gender" }, 400 { error: "partner_under_18" }) and saved on the person, never on the gym or the owner profile; off, they are ignored. Leaving them out is always accepted. Photos (images, thumbnails, per gyms[]; imagePaths is read as images; security fix 2026-10-28): each must be data:image/(png|jpeg|webp);base64,… (≤ 1.4 MB decoded (MEDIA_SRC_MAX_BYTES), a real image of that kind) or our own /storage/<cid>/<file> path; photos already stored are accepted unchanged; else 400 invalid_media_src { field, index?, reason, gymIndex } (nothing saved). At most 10 images and 10 thumbnails per gym (400 too_many_images { field, max }, counted before decoding; a gym stored with more may still be edited, but its galleries may not grow); saves that decode new photos: 30 per 10 minutes per person (429 rate_limited { retryAfterSeconds }).',
  onGuard: routeGuard('post', requireAuth('gym_operator')),
  onRequest: async (req, res) => {
    try {
      const body = req.body || {};
      let user = await resolveRequestUser(req);
      if (!user) {
        console.warn(`[gymOwnerRegister] user ${req.user.sub} missing — auto-provisioning`);
        user = await users.upsertAsync(u => u.id === req.user.sub, {
          id: req.user.sub,
          userType: req.user.userType || 'gym_operator',
          accountStatus: 'active',
          approvalStatus: 'approved',
          onboardingCompleted: false,
          createdAt: new Date().toISOString(),
        });
      }
      // Partner DOB slice 2: checked on the resolved account (fails closed without one), before any gym
      // is saved. Afterwards a failed save is logged without the value and the registration still succeeds.
      const declared = partnerDobRequiredOn() ? await personalDetailsService.checkRegistration({ user, body, fields: ['dateOfBirth', 'gender'] }) : null;
      if (declared?.error) return res.status(declared.status).json({ error: declared.error, ...(declared.field ? { field: declared.field } : {}) });
      const result = await ownerGymService.registerOwner({ user, body });
      if (result.error) return res.status(result.status).json(errorBody(result));
      if (declared) await personalDetailsService.saveRegistration({ user, changes: declared.changes, via: 'gym_owner_register' });
      res.json({ ...result, gyms: result.gyms.map(withoutDirectoryFields) });
    } catch (err) {
      console.error('[gymOwnerRegister] error:', err.message, err.meta || '');
      res.status(500).json({ error: 'registration_failed', detail: err.message });
    }
  }
};

export const ownerMyGyms = {
  created, method: 'get', path: '/owner/gyms',
  description: 'Owner: list gyms assigned to the authenticated owner. Basic cross-feature context — visible to any gym_staff regardless of their ACL scopes.',
  onGuard: routeGuard('get', requireAuth('gym_operator', 'gym_staff')),
  onRequest: async (req, res) => {
    const owner = await resolveRequestUser(req);
    if (!owner) return res.status(404).json({ error: 'user_not_found' });
    res.json((await ownerGymService.myGyms(owner)).map(withoutDirectoryFields));
  }
};

export const ownerMyInvoices = {
  created, method: 'get', path: '/owner/invoices',
  description: 'Owner: list invoices for their gyms.',
  onGuard: routeGuard('get', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('payments', 'GET /owner/invoices')]),
  onRequest: async (req, res) => {
    const owner = effectiveOperator(req, await resolveRequestUser(req));
    if (!owner) return res.status(404).json({ error: 'user_not_found' });
    res.json(await ownerGymService.myInvoices(owner));
  }
};

export const ownerMyEarnings = {
  created, method: 'get', path: '/owner/earnings',
  description: 'Owner: summary of earnings (paid invoices) for their gyms. Optional ?gymId scopes to a single owned gym.',
  onGuard: routeGuard('get', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('payments', 'GET /owner/earnings')]),
  onRequest: async (req, res) => {
    const owner = effectiveOperator(req, await resolveRequestUser(req));
    if (!owner) return res.status(404).json({ error: 'user_not_found' });
    const requestedGymId = req.query?.gymId ? String(req.query.gymId) : null;
    const result = await ownerGymService.myEarnings({ owner, requestedGymId });
    if (result.error) return res.status(result.status).json({ error: result.error }); // STRICT_GYM_SCOPE only
    res.json(result);
  }
};

export const ownerGymCheckins = {
  created, method: 'get', path: '/owner/gyms/:gymId/checkins',
  description: 'Owner: recent check-ins at a specific owned gym.',
  onGuard: routeGuard('get', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('checkins', 'GET /owner/gyms/:gymId/checkins')]),
  onRequest: async (req, res) => {
    const owner = effectiveOperator(req, await resolveRequestUser(req));
    const result = await ownerGymService.gymCheckIns({ owner, gymId: req.params.gymId, checkins });
    if (result.error) return res.status(result.status).json({ error: result.error });
    const list = result.list;
    // The public ID stays in memberName/memberPublicId for older apps; the
    // name is an extra field, behind CHECKIN_VISITOR_NAMES.
    const withNames = checkinVisitorNamesOn();
    const names = new Map();
    for (let i = 0; i < list.length; i++) {
      // The person's own code: a trainer who checked in reads FT…, a member FM…
      const pubId = await publicUserId(list[i].memberId);
      list[i].memberName = pubId;
      list[i].memberPublicId = pubId;
      // The member's username (MEMBER_USERNAMES), next to their name for the gym.
      const handle = await usernameService.handleOf(list[i].memberId);
      if (handle) list[i].username = handle;
      if (!withNames) continue;
      const id = list[i].memberId;
      if (!names.has(id)) {
        const user = await users.findByIdAsync(id);
        const trainer = user?.userType === 'trainer' ? trainers.find(t => t.userId === id) : null;
        names.set(id, visitorName({ user, trainer }));
      }
      list[i].displayName = names.get(id);
    }
    res.json(list);
  }
};

export const ownerUpdateGym = {
  created, method: 'put', path: '/owner/gyms/:gymId',
  description: 'Owner: update details of an owned gym. ownPassesOnly (boolean): sell only the gym\'s own passes, not its daily / weekly / monthly plans (docs/custom-gym-passes-api.md, "Rate card"). Photos (images, thumbnails; security fix 2026-10-28): each must be data:image/(png|jpeg|webp);base64,… (≤ 1.4 MB decoded (MEDIA_SRC_MAX_BYTES), a real image of that kind) or our own /storage/<cid>/<file> path; photos already stored are accepted unchanged (in their own field; a stored image may also be sent as a thumbnail); else 400 invalid_media_src { field, index?, reason } (nothing saved). At most 10 images and 10 thumbnails per gym (400 too_many_images { field, max }, counted before decoding; a gym stored with more may still be edited, but its galleries may not grow); saves that decode new photos: 30 per 10 minutes per person (429 rate_limited { retryAfterSeconds }).',
  onGuard: routeGuard('put', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('gyms', 'PUT /owner/gyms/:gymId')]),
  onRequest: async (req, res) => {
    try {
      const owner = effectiveOperator(req, await resolveRequestUser(req));
      const result = await ownerGymService.updateGym({ owner, gymId: req.params.gymId, body: req.body || {} });
      if (result.error) return res.status(result.status).json(errorBody(result));
      // A claimed listing (docs/gym-claims.md): `notSaved` names the public details FitFlex keeps until set-up starts.
      res.json({ ...withoutDirectoryFields(result.gym), ...(result.notSaved?.length ? { notSaved: result.notSaved } : {}) });
    } catch (err) {
      console.error('[ownerUpdateGym] error:', err.message, err.meta || '');
      res.status(500).json({ error: 'update_gym_failed', detail: err.message });
    }
  }
};

export const ownerCreateGym = {
  created, method: 'post', path: '/owner/gyms',
  description: 'Owner: add a new gym to their account. Photos (images, thumbnails; security fix 2026-10-28): each must be data:image/(png|jpeg|webp);base64,… (≤ 1.4 MB decoded (MEDIA_SRC_MAX_BYTES), a real image of that kind) or our own /storage/<cid>/<file> path; photos already stored are accepted unchanged (in their own field; a stored image may also be sent as a thumbnail); else 400 invalid_media_src { field, index?, reason } (nothing saved). At most 10 images and 10 thumbnails per gym (400 too_many_images { field, max }, counted before decoding; a gym stored with more may still be edited, but its galleries may not grow); saves that decode new photos: 30 per 10 minutes per person (429 rate_limited { retryAfterSeconds }).',
  onGuard: routeGuard('post', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('gyms', 'POST /owner/gyms')]),
  onRequest: async (req, res) => {
    try {
      // The stored row, never effectiveOperator's copy: createGym saves owner.gymIds plus the new gym, and a
      // membership-scoped copy (V2_ORG_AUTHZ enforce) would drop the owner's other links on that save. Creating a
      // gym acts on no existing gym, so the guard's scope check is the whole authorisation.
      const owner = await resolveRequestUser(req);
      if (!owner) return res.status(404).json({ error: 'user_not_found' });
      const result = await ownerGymService.createGym({ owner, body: req.body || {} });
      if (result.error) return res.status(result.status).json(errorBody(result));
      res.status(201).json(withoutDirectoryFields(result.gym));
    } catch (err) {
      console.error('[ownerCreateGym] error:', err.message, err.meta || '');
      res.status(500).json({ error: 'create_gym_failed', detail: err.message });
    }
  }
};

export const ownerDeleteGym = {
  created, method: 'post', path: '/owner/gyms/:gymId/delete',
  description: 'Owner: remove a gym from their account. Nothing is deleted (R-03): the owner\'s link to the gym ends and the gym keeps every record. → { ok: true, outcome: owner_unlinked | removal_requested }. removal_requested: this was the gym\'s last owner, so the gym stops taking new sales and visits until FitFlex staff decide what happens to it. Owners only (staff → 403 owner_only).',
  onGuard: routeGuard('post', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('gyms', 'POST /owner/gyms/:gymId/delete')]),
  onRequest: async (req, res) => {
    const owner = await resolveRequestUser(req);
    if (!owner) return res.status(404).json({ error: 'user_not_found' });
    // deleteGym saves owner.gymIds minus this gym, so it gets the stored row (a membership-scoped copy would drop
    // other links on save). Under V2_ORG_AUTHZ enforce the gym must also be one the owner's ACTIVE memberships grant;
    // off and shadow decide exactly as before (staff still get the service's owner_only first).
    const scoped = effectiveOperator(req, owner);
    if (req.orgAccess?.mode === 'enforce' && owner.userType === 'gym_operator' && !operatorGymIds(scoped).includes(req.params.gymId)) {
      return res.status(403).json({ error: 'not_your_gym' });
    }
    const result = await ownerGymService.deleteGym({ owner, gymId: req.params.gymId });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json({ ok: true, outcome: result.outcome });
  }
};

export const ownerUpdateTrainer = {
  created, method: 'post', path: '/owner/trainers/:trainerId',
  description: 'Retired: a trainer\'s profile is edited only by the trainer. Always answers 403 trainer_profile_not_editable (404/403 first if the trainer is unknown or not at the owner\'s gym). Owners add, approve/reject and remove trainers.',
  onGuard: routeGuard('post', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('trainers', 'POST /owner/trainers/:trainerId')]),
  onRequest: async (req, res) => {
    const owner = effectiveOperator(req, await resolveRequestUser(req));
    const result = await ownerGymService.updateTrainer({ owner, trainerId: req.params.trainerId, body: req.body || {} });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(result.trainer);
  }
};

export const ownerCreateTrainer = {
  created, method: 'post', path: '/owner/trainers',
  description: 'Owner: create a trainer account and assign it to one of their gyms. Photos (photoUrl, images, imageThumbnails; security fix 2026-10-28): data:image/(png|jpeg|webp);base64,… (≤ 1.4 MB decoded (MEDIA_SRC_MAX_BYTES), a real image) or our own /storage/<cid>/<file> path, else 400 invalid_media_src { field, index?, reason }.',
  onGuard: routeGuard('post', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('trainers', 'POST /owner/trainers')]),
  onRequest: async (req, res) => {
    // With invitations on, an organisation no longer sets a person's credentials.
    if (identityFlag('V2_INVITES')) {
      return res.status(400).json({
        error: 'credentials_not_accepted',
        message: 'Trainers are now invited instead of being given a PIN. Update the app and use Invite.',
        use: 'POST /orgs/gym/:gymId/invitations',
      });
    }
    try {
      const owner = effectiveOperator(req, await resolveRequestUser(req));
      if (!owner) return res.status(404).json({ error: 'user_not_found' });
      const result = await ownerGymService.createTrainer({ owner, body: req.body || {} });
      if (result.error) return res.status(result.status).json(errorBody(result));
      res.status(201).json(result.trainer);
    } catch (err) {
      console.error('[ownerCreateTrainer] error:', err.message, err.meta || '');
      res.status(500).json({ error: 'create_trainer_failed', detail: err.message });
    }
  },
};

export const ownerRemoveTrainer = {
  created, method: 'post', path: '/owner/trainers/:trainerId/remove',
  description: 'Owner: remove a trainer from all their gym(s). The trainer profile persists but is unlinked.',
  onGuard: routeGuard('post', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('trainers', 'POST /owner/trainers/:trainerId/remove')]),
  onRequest: async (req, res) => {
    const owner = effectiveOperator(req, await resolveRequestUser(req));
    const result = await ownerGymService.removeTrainer({ owner, trainerId: req.params.trainerId });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json({ ok: true });
  }
};

export const ownerListTrainers = {
  created, method: 'get', path: '/owner/trainers',
  description: 'Owner: list trainers assigned to their gyms. Optional ?gymId scopes the list to a single owned gym.',
  onGuard: routeGuard('get', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('trainers', 'GET /owner/trainers')]),
  onRequest: async (req, res) => {
    const owner = effectiveOperator(req, await resolveRequestUser(req));
    const requestedGymId = req.query?.gymId ? String(req.query.gymId) : null;
    const result = ownerGymService.listTrainers({ owner, requestedGymId });
    if (result?.error) return res.status(result.status).json({ error: result.error }); // STRICT_GYM_SCOPE only
    res.json(result);
  }
};

export const ownerPendingTrainers = {
  created, method: 'get', path: '/owner/trainers/pending',
  description: 'Owner: list trainers who self-registered and applied to join one of their gyms, awaiting approval.',
  onGuard: routeGuard('get', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('trainers', 'GET /owner/trainers/pending')]),
  onRequest: async (req, res) => {
    const owner = effectiveOperator(req, await resolveRequestUser(req));
    res.json(ownerGymService.pendingTrainers({ owner }));
  }
};

export const ownerDecideTrainerJoin = {
  created, method: 'post', path: '/owner/trainers/:trainerId/decision',
  description: "Owner: approve or reject a trainer's request to join one of their gyms.",
  onGuard: routeGuard('post', [requireAuth('gym_operator', 'gym_staff'), requireGymAccess('trainers', 'POST /owner/trainers/:trainerId/decision')]),
  onRequest: async (req, res) => {
    const owner = effectiveOperator(req, await resolveRequestUser(req));
    const { gymId, decision } = req.body || {};
    const result = await ownerGymService.decideTrainerJoin({ owner, trainerId: req.params.trainerId, gymId, decision, actorId: req.user?.sub });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(result.trainer);
  }
};
