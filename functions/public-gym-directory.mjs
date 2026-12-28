// Gym directory Phase 3 — the public read of listed gyms, for the member app and the website
// (docs/public-gym-directory.md).
//
// Dormant: every route answers 404 feature_disabled until GYM_DIRECTORY and GYM_DIRECTORY_PUBLIC are both on. No sign-in.
// Listings only: partner gyms stay on GET /gyms, so an app that does not know about listings never receives one.
import '../src/bootstrap/init.mjs';
import { gymDirectoryService as svc } from '../src/bootstrap/services.mjs';
import { clientAddress } from '../src/shared/client-address.mjs';
import { requireGymDirectoryPublic } from '../src/shared/feature-flags.mjs';
import { PUBLIC_DIRECTORY_BASE } from '../src/shared/public-gym-directory.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { createVendorLimiter, limitOrNull } from '../src/shared/vendor-rate-limit.mjs';

const created = new Date().toISOString();
// Per address and per server. Phones on one mobile network can share an address, so these only stop a runaway client.
const reads = createVendorLimiter({ perMinute: 300 });
const pictures = createVendorLimiter({ perMinute: 1500 });
export const resetPublicGymDirectoryLimits = () => { reads.reset(); pictures.reset(); };
const limited = limiter => (req, res, next) => { if (!limitOrNull(limiter, clientAddress(req), res)) next(); };
const guard = limiter => routeGuard('get', [requireGymDirectoryPublic, limited(limiter)]);

/** Never kept by a browser or a proxy: an owner's "no" has to take effect at once. */
function send(res, result) {
  const { error, status, ...rest } = result;
  res.setHeader('Cache-Control', 'no-store');
  return error ? res.status(status || 400).json({ error }) : res.status(200).json(rest);
}
const route = (path, description, run) => ({
  created, method: 'get', path: `${PUBLIC_DIRECTORY_BASE}${path}`, description: `Public (GYM_DIRECTORY_PUBLIC): ${description}`, onGuard: guard(reads),
  onRequest: async (req, res) => {
    try { return send(res, await run(req)); } catch (err) {
      console.error(`[public-gym-directory] GET ${path || '/'} failed:`, err?.message);
      return res.status(500).json({ error: 'gym_directory_failed' });
    }
  },
});

export const publicDirectoryList = route('', 'gyms listed for information only, by name: { gyms [{ id, kind listing, name, description, area { region, district, ward, neighbourhood }, address, coordinates, phone, email, website, socialLinks, operatingHours, amenities, temporarilyClosed, photos [{ id, description, width, height, small, large }] }] }. No partner gyms; no price, plan or pass: nothing can be bought or used at these gyms through FitFlex.',
  () => svc.publicList());
export const publicDirectoryGet = route('/:id', 'one listed gym { gym }. A record merged into another answers { movedTo { id, kind listing | partner } }. Not published, taken down, archived or closed for good: 404 not_found.',
  req => svc.publicGet({ id: req.params?.id }));
export const publicDirectoryPhoto = {
  created, method: 'get', path: `${PUBLIC_DIRECTORY_BASE}/:id/photos/:photoId`,
  description: 'Public (GYM_DIRECTORY_PUBLIC): a photo of a listed gym. ?size = small | large (default). WebP, never cached. 404 not_found when the gym is not shown; 410 photo_withdrawn once its permission is withdrawn.',
  onGuard: guard(pictures),
  onRequest: async (req, res) => {
    try {
      const result = await svc.publicPhotoFile({ id: req.params?.id, photoId: req.params?.photoId, size: req.query?.size });
      if (result.error) return send(res, result);
      res.status(200);
      res.setHeader('Content-Type', result.file.mimeType);
      res.setHeader('Content-Length', String(result.file.buffer.length));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.end(result.file.buffer);
    } catch (err) {
      console.error('[public-gym-directory] photo failed:', err?.message);
      return res.status(500).json({ error: 'gym_directory_failed' });
    }
  },
};
