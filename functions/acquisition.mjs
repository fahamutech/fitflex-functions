// Acquisition gateway (initiative IOS) — the backend of the one permanent install link, www.fitflex.africa/join:
//   GET  /public/app-distribution        where the link sends Android and iPhone visitors (public, cached)
//   POST /public/acquisition/events      cookie-less events from the /join page (public, always 204)
//   GET|POST /me/acquisition-source      a signed-in person's own "how did you hear of us" (first write wins)
//   GET|PUT /admin/app-distribution      the team manages the store addresses (scope growth, audited)
//   GET  /admin/acquisition/overview     the funnel report (scope growth)
// Dormant unless ACQUISITION_GATEWAY is set: the public config answers { enabled: false } and every other route
// 404 feature_disabled, before sign-in is checked. Rules: src/shared/acquisition.mjs; docs: ACQUISITION_GATEWAY.md.
import '../src/bootstrap/init.mjs';
import { requireAuth, requireAcl } from '../src/auth/jwt.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { requireAcquisitionGateway } from '../src/shared/feature-flags.mjs';
import { clientAddress } from '../src/shared/client-address.mjs';
import { createVendorLimiter } from '../src/shared/vendor-rate-limit.mjs';
import { eventOriginAllowed, EVENT_MAX_BYTES, EVENT_RATE_PER_MINUTE } from '../src/shared/acquisition.mjs';
import { acquisitionService as svc } from '../src/bootstrap/services.mjs';

const created = new Date().toISOString();
export const APP_DISTRIBUTION_CACHE_CONTROL = 'public, max-age=300';
const adminGuards = [requireAcquisitionGateway, requireAuth('admin'), requireAcl('growth')];
// In memory, per server, keyed by the client address. The address is used for this count only and is never stored.
const eventLimiter = createVendorLimiter({ perMinute: EVENT_RATE_PER_MINUTE, maxTracked: 20_000 });

function send(res, result) {
  if (result?.error) {
    const { status, ...body } = result;
    return res.status(status || 400).json(body);
  }
  return res.status(200).json(result);
}
const etagMatches = (header, etag) => Boolean(header)
  && String(header).split(',').map(t => t.trim().replace(/^W\//, '')).some(t => t === '*' || t === etag);
/** The unread request body as text, or '' when it is longer than max, already read, or not text (as /website/events). */
function readSmallText(req, max) {
  if (!req || typeof req.on !== 'function' || req.readableEnded || req.complete && !req.readable) return Promise.resolve('');
  return new Promise((resolve) => {
    let size = 0; const parts = [];
    const done = (v) => { req.removeAllListeners?.('data'); resolve(v); };
    req.on('data', (c) => { size += c.length; if (size > max) return done(''); parts.push(c); });
    req.on('end', () => done(Buffer.concat(parts).toString('utf8')));
    req.on('error', () => done(''));
  });
}
const sizeOf = (body) => { try { return JSON.stringify(body ?? null).length; } catch { return Infinity; } };

// ── Public ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export const publicAppDistribution = {
  created, method: 'get', path: '/public/app-distribution',
  description: 'Public, no sign-in: where the permanent install link (www.fitflex.africa/join) sends people. ACQUISITION_GATEWAY off → 200 { enabled: false }. On → 200 { enabled: true, version, android: { available, url|null }, ios: { available, channel: testflight|app_store|none, url|null, beta }, maintenance: { en|null, sw|null }, iosInstructions: { en|null, sw|null }, verifiedAt|null }. A url is given only for a platform that is switched on and whose saved address still passes the store-address check (Google Play page of the FitFlex app, a TestFlight public link, or an App Store page); ios.url is the address of the channel in use, never the other one. Never includes the build expiry or who changed it. ETag + Cache-Control: public, max-age=300; send If-None-Match to get 304. The server keeps the answer for 30 s.',
  responseSample: {
    enabled: true, version: 4, android: { available: true, url: 'https://play.google.com/store/apps/details?id=com.fitflexafrica.mobile' },
    ios: { available: false, channel: 'none', url: null, beta: false }, maintenance: { en: null, sw: null }, iosInstructions: { en: null, sw: null }, verifiedAt: null,
  },
  onRequest: async (req, res) => {
    let out;
    try {
      out = await svc.publicConfig();
    } catch (err) {
      console.error('[acquisition] public config failed:', err?.message);
      res.setHeader('Cache-Control', 'no-store');
      return res.status(503).json({ error: 'app_distribution_unavailable' });
    }
    res.setHeader('ETag', out.etag);
    res.setHeader('Cache-Control', APP_DISTRIBUTION_CACHE_CONTROL);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (etagMatches(req.headers?.['if-none-match'], out.etag)) return res.status(304).end();
    return res.status(200).json(out.body);
  },
};

export const publicAcquisitionEvent = {
  created, method: 'post', path: '/public/acquisition/events',
  description: 'Public, no sign-in (ACQUISITION_GATEWAY on, else 404 feature_disabled): one event from the /join page. Body: { event: page_view|platform_detected|platform_selected|android_click|ios_testflight_click|ios_app_store_click|partner_click|lead_submitted, visitId (16 to 40 of A-Z a-z 0-9 _ -, random per page load, never a cookie), platform: android|ios|desktop|other, lang: en|sw, page (path only), attribution: { source, medium, campaign, content, partner, ref } } → always 204. Counted once per (visitId, event), only from the origins in ACQUISITION_ORIGINS (a request with no Origin header is counted only off production), at most 60 a minute per address and 3000 a minute per server. page is kept only when it is /join, /join/, /sw/join or /sw/join/ (else stored empty). A bad attribution value, or one that looks like a phone number (9 to 15 digits) or a mailbox, is stored as null; a visitId made only of digits drops the event. Rows are deleted after 400 days. Accepts text/plain as well as JSON. Stores no address, no user agent and no hash of either.',
  requestSample: { event: 'android_click', visitId: 'k3J9x0QmVt1b7Zc2LpXa', platform: 'android', lang: 'sw', page: '/join', attribution: { source: 'instagram', medium: 'social', campaign: 'jan-launch', partner: 'gym-msasani' } },
  onGuard: routeGuard('post', [requireAcquisitionGateway]),
  onRequest: async (req, res) => {
    res.set?.('Cache-Control', 'no-store');
    if (eventOriginAllowed(req.headers?.origin) && eventLimiter.allow(clientAddress(req)).ok) {
      // The page sends text/plain (a "simple" request, so no preflight); the JSON parser leaves that body unread,
      // so it is read here, at most EVENT_MAX_BYTES. A JSON body (application/json) arrives parsed.
      // Should a text parser ever be added in front, the body arrives as a string and is parsed the same way.
      let body = req.body;
      const asJson = (t) => { try { return t && t.length <= EVENT_MAX_BYTES ? JSON.parse(t) : null; } catch { return null; } };
      const parsed = body && typeof body === 'object' && Object.keys(body).length > 0;
      if (typeof body === 'string') body = asJson(body);
      else if (!parsed) body = await readSmallText(req, EVENT_MAX_BYTES).then(t => { try { return t ? JSON.parse(t) : null; } catch { return null; } });
      if (body && sizeOf(body) <= EVENT_MAX_BYTES) {
        try { await svc.recordEvent({ body }); } catch { /* a count is never worth an error to the visitor */ }
      }
    }
    return res.status(204).end();
  },
};

// ── A signed-in person ───────────────────────────────────────────────────────────────────────────────────────────────

export const myAcquisitionSource = {
  created, method: 'get', path: '/me/acquisition-source',
  description: 'Any signed-in account (ACQUISITION_GATEWAY on, else 404 feature_disabled): has this account already said how it heard of FitFlex? → { set: boolean }. Nothing else is returned.',
  onGuard: routeGuard('get', [requireAcquisitionGateway, requireAuth()]),
  onRequest: async (req, res) => send(res, await svc.userSourceSet({ userId: req.user.sub })),
};

export const saveMyAcquisitionSource = {
  created, method: 'post', path: '/me/acquisition-source',
  description: 'Any signed-in account (ACQUISITION_GATEWAY on, else 404 feature_disabled): say once how you heard of FitFlex. Body: { method: self_reported|link, heardVia?: instagram|facebook|whatsapp|tiktok|friend|gym|trainer|vendor|employer|hotel|event|website|other, source?, medium?, campaign?, partner?, ref? } (the campaign values are lower-cased and must be [a-z0-9][a-z0-9._-]{0,63}; a bad one, or one that looks like a phone number or a mailbox, is dropped). Everything here is CLIENT-ASSERTED: it is counted for marketing and must never be used for partner credit, referral rewards or payouts. First write wins → 200 { saved: true }, or 200 { saved: false, reason: "already_set" }. 400 invalid_method, 400 nothing_to_save (none of heardVia, source, campaign, partner, ref was usable). The row is removed with the account.',
  requestSample: { method: 'self_reported', heardVia: 'instagram' },
  onGuard: routeGuard('post', [requireAcquisitionGateway, requireAuth()]),
  onRequest: async (req, res) => send(res, await svc.saveUserSource({ userId: req.user.sub, body: req.body || {} })),
};

// ── Admin (growth) ───────────────────────────────────────────────────────────────────────────────────────────────────

const ADMIN_SHAPE = '{ androidUrl, androidAvailable, iosTestflightUrl, iosAppStoreUrl, iosChannel, iosAvailable, maintenanceEn, maintenanceSw, iosInstructionsEn, iosInstructionsSw, lastVerifiedAt, testflightBuildLabel, testflightBuildExpiresAt, version, updatedAt, updatedBy, expiry: { daysLeft|null, state: unknown|ok|warn_30|warn_14|warn_7|expired }, history: [last 20 { at, actor, reason, before, after }] }';

export const adminAppDistribution = {
  created, method: 'get', path: '/admin/app-distribution',
  description: `Admin (growth; ACQUISITION_GATEWAY on, else 404 feature_disabled): the install link's store addresses. → ${ADMIN_SHAPE}. history before/after hold the fields that changed and the version.`,
  onGuard: routeGuard('get', adminGuards),
  onRequest: async (_req, res) => send(res, await svc.adminGet()),
};

export const adminUpdateAppDistribution = {
  created, method: 'put', path: '/admin/app-distribution',
  description: `Admin (growth; ACQUISITION_GATEWAY on, else 404 feature_disabled): change the store addresses. Body: any of androidUrl, androidAvailable, iosTestflightUrl, iosAppStoreUrl, iosChannel (testflight|app_store|none), iosAvailable, maintenanceEn, maintenanceSw, iosInstructionsEn, iosInstructionsSw (text up to 600), lastVerifiedAt, testflightBuildLabel (up to 40), testflightBuildExpiresAt (ISO-8601 times), plus reason (always required; the only reason error is 400 reason_required) and expectedVersion (the version you loaded). Send only what changed; null or "" clears a text, an address or a time. androidUrl must be https://play.google.com/store/apps/details?id=<the FitFlex package>; iosTestflightUrl https://testflight.apple.com/join/<code>; iosAppStoreUrl https://apps.apple.com/[cc/]app/[name/]id<IOS_APP_STORE_ID> for the FitFlex app only, with no query string or fragment. 400 reason_required, 400 expected_version_required, 400 nothing_to_change, 400 invalid_url { field }, 400 invalid_date { field } (lastVerifiedAt, testflightBuildExpiresAt), 400 invalid_field { field }, 400 channel_url_missing { field } (a platform cannot be available without its address), 409 version_conflict { currentVersion }. The change and its audit row (action app_distribution.update) are saved together. → the same shape as GET.`,
  requestSample: { iosTestflightUrl: 'https://testflight.apple.com/join/AbCd1234', iosChannel: 'testflight', iosAvailable: true, testflightBuildLabel: '1.0.5 (42)', testflightBuildExpiresAt: '2027-03-20T00:00:00.000Z', reason: 'New public TestFlight link', expectedVersion: 1 },
  onGuard: routeGuard('put', adminGuards),
  onRequest: async (req, res) => send(res, await svc.adminUpdate({ body: req.body || {}, actorId: req.user.sub })),
};

export const adminAcquisitionOverview = {
  created, method: 'get', path: '/admin/acquisition/overview',
  description: 'Admin (growth; ACQUISITION_GATEWAY on, else 404 feature_disabled): the acquisition funnel for ?from=YYYY-MM-DD&to=YYYY-MM-DD (East Africa Time days, to inclusive, default the last 30, at most 92; 400 invalid_range). → { range: { from, to }, attributionTrust: "client_asserted", smallGroupMin: 5, web: { visits, byPlatform: { android, ios, desktop, other }, androidClicks, iosTestflightClicks, iosAppStoreClicks, partnerClicks, leads }, registrations: { total, attributed, selfReported, unattributed }, attributedFunnel: { registered, checkedIn, paid }, trend: [{ day, visits, storeClicks, registrations }], campaigns: [{ source, medium, campaign, visits, storeClicks, registered, checkedIn|null, paid|null }] (top 100 by visits), partners: [{ partner, ref, visits, storeClicks, registered, checkedIn|null, paid|null }] (one row per partner key, the same on the web side and the account side: the code ref when the event or answer carries one, else the partner name, so /join visits that carry partner + ref and app answers that carry only that ref are one row; ref is null on a row keyed on a name; partner is a label, the one name the row\'s events and answers agree on, null when none names one or they disagree; names are never mapped to codes) (in both lists checkedIn and paid are null when registered is below 5, so one person\'s payment cannot be read from a unique ref), heardVia: [{ heardVia, count }] }. Visits and clicks are distinct page loads; registrations are member accounts created in the range. Web numbers and account numbers are matched only by campaign or partner key, never by person. Attribution is what clients said (attributionTrust): for marketing counts, never for partner credit or payouts.',
  onGuard: routeGuard('get', adminGuards),
  onRequest: async (req, res) => send(res, await svc.overview({ query: req.query || {} })),
};
