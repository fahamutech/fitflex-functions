// UAT test sign-in (src/services/uat-sign-in-service.mjs). Both routes answer 404 unless the backend runs as UAT
// (FITFLEX_ENV=uat, never NODE_ENV=production). Links are issued only by the operator script, never by a route.
import '../src/bootstrap/init.mjs';
import { requireAuth } from '../src/auth/jwt.mjs';
import { uatSignInService } from '../src/bootstrap/services.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { clientAddress } from '../src/shared/client-address.mjs';
import { createVendorLimiter, limitOrNull } from '../src/shared/vendor-rate-limit.mjs';

const created = new Date().toISOString();
// Codes are 256-bit random values; the limit only keeps a broken client from hammering the database.
const redeemLimiter = createVendorLimiter({ perMinute: 20 });
const noStore = res => res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });

export const uatSignInRedeem = {
  created, method: 'post', path: '/auth/uat/redeem',
  description: 'UAT ONLY (FITFLEX_ENV=uat; 404 otherwise): exchange a one-time test sign-in code (from scripts/uat-staff.mjs) for a staff session of at most 8 hours. Body { code }. A code works once, for 15 minutes, and a newer link for the same test person revokes it. 400 link_invalid; 401 link_used_expired_or_replaced; 429 rate_limited.',
  requestSample: { code: '…43 characters…' },
  responseSample: { token: 'jwt…', expiresInSeconds: 28800, user: { id: 'uat_gd_rep', userType: 'admin', portalUser: true, aclPermissions: ['directory'] } },
  onRequest: async (req, res) => {
    noStore(res);
    if (!uatSignInService.available()) return res.status(404).json({ error: 'not_found' });
    const limited = limitOrNull(redeemLimiter, clientAddress(req), res);
    if (limited) return limited;
    const result = await uatSignInService.redeem(req.body?.code);
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(result);
  },
};

export const uatSignOut = {
  created, method: 'post', path: '/auth/uat/sign-out',
  description: 'UAT ONLY (404 otherwise): end every session of the signed-in UAT test person on the server (signing out in the portal calls it). 403 not_a_uat_account for anyone else.',
  onGuard: routeGuard('post', requireAuth()),
  onRequest: async (req, res) => {
    noStore(res);
    if (!uatSignInService.available()) return res.status(404).json({ error: 'not_found' });
    const result = await uatSignInService.endSessions(req.user?.sub);
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(result);
  },
};
