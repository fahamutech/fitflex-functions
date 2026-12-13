// Gym catalogue REST surface — public discovery + admin CRUD.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl, optionalSessionClaims } from '../src/auth/jwt.mjs';
import { hideTrainerPass, canSeeTrainerPass } from '../src/shared/trainer-access.mjs';
import { gymService, partnerGate, moderationGate, gymPayoutOwner, gymVisibility, gymStateService } from '../src/bootstrap/services.mjs';
import { chain } from '../src/shared/route-guard.mjs';

const created = new Date().toISOString();

// These routes are open, so a gym goes out with its public fields only.
// Trainer-pass pricing is for trainers only: anonymous callers and members
// get gyms without it. (Owners read their gyms via /owner/gyms, admins via
// /admin/gyms.)
function forViewer(req, gym) {
  const claims = optionalSessionClaims(req);
  const shown = gymService.publicGym(gym);
  return canSeeTrainerPass(claims?.userType) ? shown : hideTrainerPass(shown);
}

export const listGyms = {
  created, method: 'get', path: '/gyms',
  description: 'Public list of active gyms. Public fields only: no commission rate, payout details, TIN or listing controls.',
  responseSample: [{ id: 'gym_001', name: 'Iron Paradise Masaki', tier: 'standard' }],
  // Note: the mobile app fetches this list once and reuses it for both the
  // gym grid (thumbnails) and the gym detail carousel (full images) — there
  // is no separate per-gym fetch — so both `images` and `thumbnails` must be
  // present here. Payload size is instead controlled by compressing images
  // to WebP and capping dimensions at upload time (see image-upload.tsx /
  // gym_form_page.dart), not by trimming the array server-side.
  // verified: the owner's KYC outcome (D4); profileComplete: the old automatic check.
  // Verified gyms first, each group in its usual order.
  onRequest: async (req, res) => {
    const blocked = await moderationGate.blocked('gym');             // pending, rejected, suspended or hidden in moderation
    const shown = await partnerGate.badgeGyms((await gymService.listActiveAsync()).filter(g => !blocked.has(g.id)));
    res.json([...shown.filter(g => g.verified === true), ...shown.filter(g => g.verified !== true)].map(g => forViewer(req, g)));
  }
};

export const getGym = {
  created, method: 'get', path: '/gyms/:id',
  description: 'Get a single gym. Public fields only: no commission rate, payout details, TIN or listing controls. A gym that is not on the public gym list (suspended, inactive, closed or not yet a partner) answers 404 not_found, except to admins, its own owners and staff, and people with history there (a visit, plan, pass or trainer booking).',
  onRequest: async (req, res) => {
    // Read from the database, not the in-memory copy, so a status change made elsewhere counts at once.
    const g = await gymService.loadById(req.params.id);
    if (!g || await moderationGate.isBlocked('gym', g.id)) return res.status(404).json({ error: 'not_found' });
    if (!(await gymVisibility.mayView(optionalSessionClaims(req), g))) return res.status(404).json({ error: 'not_found' });
    const [shown] = await partnerGate.badgeGyms([g]);
    res.json(forViewer(req, shown));
  }
};

// Every admin gym row also says who is paid for it (GYM_PAYOUT_OWNER):
// payoutOwnerId (stored, or null), owners [{ id, displayName, email }] and
// payoutOwner { mode, ownerId, source, reason } — who would be paid now.
const withPayoutOwner = async gym => (await gymPayoutOwner.decorateAdminGyms([gym]))[0];

export const adminListGyms = {
  created, method: 'get', path: '/admin/gyms',
  description: 'Admin: list partner gyms. Directory records (status listed, never commercial) are left out unless ?directory=include. Each row also has payoutOwnerId, owners [{ id, displayName, email }] and payoutOwner { mode: named | first_owner, ownerId, source: named | only_owner | first_owner, reason: payout_owner_required | no_owner_account }.',
  onGuard: chain(requireAuth('admin'), requireAcl('gyms')),
  onRequest: async (req, res) => res.json(await gymPayoutOwner.decorateAdminGyms(gymService.listAdmin({ full: req.query?.full, directory: req.query?.directory })))
};

export const adminUpsertGym = {
  created, method: 'post', path: '/admin/gyms',
  description: 'Admin: create or update a gym (tier set here only — audit logged).',
  requestSample: { id: 'gym_006', name: 'New Gym', tier: 'midtier', location: 'DSM', perVisitRate: 8000, commissionRate: 12 },
  onGuard: chain(requireAuth('admin'), requireAcl('gyms')),
  onRequest: async (req, res) => {
    const result = await gymService.upsert({ body: req.body || {}, actorId: req.user?.sub });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(await withPayoutOwner(result.gym));
  }
};

const payoutOwnerGuard = chain(requireAuth('admin'), requireAcl('gyms', 'owners'));

export const adminGymPayoutOwner = {
  created, method: 'get', path: '/admin/gyms/:id/payout-owner',
  description: 'Admin: who is paid for a gym — { gymId, payoutOwnerId, owners [{ id, displayName, email }], payoutOwner { mode, ownerId, source, reason } }. reason payout_owner_required: 2+ owners and none named (GYM_PAYOUT_OWNER on).',
  onGuard: payoutOwnerGuard,
  onRequest: async (req, res) => {
    const result = await gymPayoutOwner.adminView(req.params.id);
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(result);
  }
};

export const adminSetGymPayoutOwner = {
  created, method: 'put', path: '/admin/gyms/:id/payout-owner',
  description: 'Admin: name the gym\'s payout owner — body { ownerId } (must be one of the gym\'s owners: 409 not_a_gym_owner) — or clear it with { ownerId: null }. Audited (gym_payout_owner_set / gym_payout_owner_cleared). Answers as GET. Stored with GYM_PAYOUT_OWNER off too; only read when it is on.',
  requestSample: { ownerId: 'usr_ab12cd34' },
  onGuard: payoutOwnerGuard,
  onRequest: async (req, res) => {
    const body = req.body || {};
    if (!('ownerId' in body)) return res.status(400).json({ error: 'ownerId_required' });
    const result = await gymPayoutOwner.setPayoutOwner({ gymId: req.params.id, ownerId: body.ownerId, actorId: req.user?.sub });
    if (result.error) {
      const { error, status, ...extra } = result;
      return res.status(status).json({ error, ...extra });
    }
    res.json(result);
  }
};

export const adminDeleteGym = {
  created, method: 'delete', path: '/admin/gyms/:id',
  description: 'Admin: delete a gym created by mistake. Only a gym nothing refers to can be deleted: a gym with any history (visits, invoices, payouts, owners, staff, trainers, bookings, plans, reviews, messages …) answers 409 gym_has_activity_or_operator, with referencedBy [table names] when other records hold it. Such a gym is closed or unpublished instead, which keeps every record.',
  onGuard: chain(requireAuth('admin'), requireAcl('gyms')),
  onRequest: async (req, res) => {
    const result = await gymService.remove({ id: req.params.id, actorId: req.user?.sub });
    if (result.error) {
      const { error, status, ...extra } = result;
      return res.status(status).json({ error, ...extra });
    }
    res.json({ ok: true, gym: result.gym });
  }
};

// ── Gym directory Phase 1B: admin state tools (GYM_DIRECTORY; 404 feature_disabled while off) ──────────────────────

export const adminCreateDirectoryRecord = {
  created, method: 'post', path: '/admin/gym-directory/records',
  description: 'Admin (GYM_DIRECTORY): create a directory record — a gym FitFlex lists for discovery only. Starts unclaimed, never commercial, draft (not shown), with no tier, prices, commission or payment details. Body: { name, infoSource, location?, publicPhone?, publicEmail?, publicWebsite?, regionId?, cityId?, districtId?, neighbourhood?, description?, slug?, infoVerifiedAt? }. It never appears in GET /gyms, discovery, pass lists or any sale. 404 feature_disabled while off.',
  onGuard: chain(requireAuth('admin'), requireAcl('gyms')),
  onRequest: async (req, res) => {
    const result = await gymStateService.createDirectoryRecord({ body: req.body || {}, actorId: req.user?.sub });
    if (result.error) {
      const { error, status, ...extra } = result;
      return res.status(status).json({ error, ...extra });
    }
    res.status(201).json({ gym: result.gym });
  }
};

export const adminChangeGymState = {
  created, method: 'post', path: '/admin/gyms/:id/state',
  description: "Admin (GYM_DIRECTORY): change a gym's state with a reason. Body: { reason, commercialStatus?, listingVisibility?, operatingStatus?, ownershipStatus? (disputed | unclaimed only), publicationBasis?, publicationBasisNote?, ownerReviewRequired? }. Suspending or closing stops new sales and visits only: paid plans, visits, invoices and payouts are kept. A gym that began as a directory listing is never made active without an owner whose KYC is approved. 409 gym_state_invalid { reason } for a combination that is not allowed. Audited. 404 feature_disabled while off.",
  onGuard: chain(requireAuth('admin'), requireAcl('gyms')),
  onRequest: async (req, res) => {
    const { reason, ...changes } = req.body || {};
    const result = await gymStateService.transition({ gymId: req.params.id, changes, reason, actorId: req.user?.sub });
    if (result.error) {
      const { error, status, ...extra } = result;
      return res.status(status).json({ error, ...extra });
    }
    res.json({ gym: result.gym });
  }
};
