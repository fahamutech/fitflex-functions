// Admin gym-owner/operator management REST surface.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { adminOwnerService } from '../src/bootstrap/services.mjs';
import { chain } from '../src/shared/route-guard.mjs';

const created = new Date().toISOString();

export const adminListGymOwners = {
  created, method: 'get', path: '/admin/gym-owners',
  description: 'Admin: list gym owner/operator profiles with assigned gym. Pass ?refs=true for a lightweight id/displayName/email/gymIds projection (used by pages that only need owner names, e.g. the gyms table).',
  onGuard: chain(requireAuth('admin'), requireAcl('owners')),
  onRequest: async (req, res) => res.json(await (req.query?.refs === 'true' ? adminOwnerService.listRefs() : adminOwnerService.list()))
};

export const adminUpsertGymOwner = {
  created, method: 'post', path: '/admin/gym-owners',
  description: 'Admin: create or update gym owner profile and gym assignment. Giving someone a gym that is only a directory listing makes it claimed, so it also needs `directory_manage` (403 acl_forbidden); a merged or archived listing is refused (409).',
  onGuard: chain(requireAuth('admin'), requireAcl('owners')),
  onRequest: async (req, res) => {
    const result = await adminOwnerService.upsert({ body: req.body || {}, actor: req.user });
    if (result.error) return res.status(result.status).json({ error: result.error, ...(result.requiredScope ? { requiredScope: result.requiredScope } : {}), ...(result.existingRole ? { existingRole: result.existingRole } : {}) });
    res.status(result.created ? 201 : 200).json(result.owner);
  }
};

export const adminDeleteGymOwner = {
  created, method: 'delete', path: '/admin/gym-owners/:id',
  description: 'Admin: delete a gym owner/operator profile if it has no check-in activity. Optional body.reason (stored in the audit log; render it as plain text); required (400 reason_required) when ADMIN_REASONS_REQUIRED is on. The audit row is written first: if that fails nothing is deleted.',
  onGuard: chain(requireAuth('admin'), requireAcl('owners')),
  onRequest: async (req, res) => {
    const result = await adminOwnerService.remove({ id: req.params.id, actorId: req.user?.sub, reason: req.body?.reason });
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json({ ok: true, owner: result.owner });
  }
};
