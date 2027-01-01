// Platform settings + trainer specialties REST surface (public catalogue + admin edit).
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { settingsService } from '../src/bootstrap/services.mjs';

const created = new Date().toISOString();

export const publicSubscriptionTiers = {
  created, method: 'get', path: '/subscription-tiers',
  description: 'Public: subscription tier catalogue from platform settings, including gym tier access per plan.',
  onRequest: (_req, res) => res.json(settingsService.publicTiers())
};

export const adminGetSettings = {
  created, method: 'get', path: '/admin/settings',
  description: 'Admin: get platform settings (tiers, bands, payment period, etc.).',
  onGuard: routeGuard('get', [requireAuth('admin'), requireAcl('settings')]),
  onRequest: (_req, res) => res.json(settingsService.adminGet())
};

export const adminUpdateSettings = {
  created, method: 'put', path: '/admin/settings',
  description: 'Admin: update platform settings. `manualPayment` { lipaNamba, accountName, network?, qr? (the text of its QR) } is the Lipa Namba members pay by hand while LIPA_NAMBA_PAYMENTS is on; null clears it; needs `reason`; 400 manual_payment_invalid { field, reason? }. subscriptionTiers must be a non-empty list of complete rows: 400 invalid_subscription_tier with tier + field (field subscriptionTiers with reason empty | none_on_sale when the list is empty or every row is switched off). A save that removes, renames or switches off a tier on sale that members still hold (active/pending/suspended pass, pending upgrade, corporate seats, active sponsored-pass benefit, B2B pass entitlement for this month or later) is 409 tier_in_use { tier, holders } and nothing is saved.',
  onGuard: routeGuard('put', [requireAuth('admin'), requireAcl('settings')]),
  onRequest: async (req, res) => {
    const result = await settingsService.adminUpdate({ body: req.body || {}, actorId: req.user.sub });
    // An incomplete pass tier is refused, naming the tier and the field.
    if (result?.error) {
      const { status, ...body } = result;
      return res.status(status).json(body);
    }
    res.json(result);
  }
};

export const publicGetSpecialties = {
  created, method: 'get', path: '/settings/specialties',
  description: 'Public: list trainer specialty options.',
  onRequest: (_req, res) => res.json(settingsService.getSpecialtiesList())
};

export const adminGetSpecialties = {
  created, method: 'get', path: '/admin/settings/specialties',
  description: 'Admin: get trainer specialty list.',
  // Any admin: the Trainers page (scope 'trainers') reads it too, and /settings/specialties is public anyway.
  onGuard: routeGuard('get', requireAuth('admin')),
  onRequest: (_req, res) => res.json(settingsService.getSpecialtiesList())
};

export const adminAddSpecialty = {
  created, method: 'post', path: '/admin/settings/specialties',
  description: 'Admin: add a trainer specialty.',
  onGuard: routeGuard('post', [requireAuth('admin'), requireAcl('settings')]),
  onRequest: async (req, res) => {
    const result = await settingsService.addSpecialty(req.body?.name);
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(result.specialties);
  }
};

export const adminDeleteSpecialty = {
  created, method: 'delete', path: '/admin/settings/specialties/:name',
  description: 'Admin: remove a trainer specialty.',
  onGuard: routeGuard('delete', [requireAuth('admin'), requireAcl('settings')]),
  onRequest: async (req, res) => {
    const name = decodeURIComponent(req.params.name || '');
    const result = await settingsService.deleteSpecialty(name);
    res.json(result.specialties);
  }
};
