// A member sends their own recorded runs to their own Strava (STRAVA_SEND; docs/strava-send.md).
// Dormant: every route answers 404 feature_disabled until STRAVA_SEND is on and the four Strava settings are there.
// Never logged: a token, a code, a place, a run's name.
import '../src/bootstrap/init.mjs';
import { requireAuth } from '../src/auth/jwt.mjs';
import { stravaService as svc } from '../src/bootstrap/services.mjs';
import { stravaSendOn } from '../src/shared/feature-flags.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { stravaConfig } from '../src/shared/strava.mjs';

const created = new Date().toISOString();
const on = (_req, res, next) => (stravaSendOn() && stravaConfig() ? next() : res.status(404).json({ error: 'feature_disabled' }));
const member = (method, path, description, run) => ({
  created, method, path, description: `Member (STRAVA_SEND): ${description}`,
  onGuard: routeGuard(method, [on, requireAuth('member')]),
  onRequest: async (req, res) => {
    try {
      const { error, status, ...rest } = await run({ userId: req.user.sub, id: req.params?.id, body: req.body || {} });
      return error ? res.status(status || 400).json({ error }) : res.status(200).json(rest);
    } catch (err) {
      console.error(`[strava] ${method} ${path} failed:`, err?.code ?? err?.name);
      return res.status(500).json({ error: 'strava_failed' });
    }
  },
});

export const myStrava = member('get', '/me/strava', 'whether Strava is connected: { connected }.', a => svc.status(a.userId));
export const myStravaConnect = member('post', '/me/strava/connect', 'the Strava page that asks for permission to upload: { url }. Body: web (true from a browser). The link works for 10 minutes.', a => svc.connect(a.userId, { web: a.body.web === true }));
export const myStravaDisconnect = member('delete', '/me/strava', 'stop: the tokens are deleted and Strava is told. Runs already on Strava stay there. { connected: false }.', a => svc.disconnect(a.userId));
export const myRunOnStrava = member('get', '/me/activities/:id/strava', 'one recorded run: { connected, state: none | processing | sent, url? }. 404 not_found; 409 not_a_recorded_run.', a => svc.runStatus(a.userId, a.id));
export const sendMyRunToStrava = member('post', '/me/activities/:id/strava', 'send one recorded run, with its route and name, to the member\'s Strava. Once: a repeat answers how the first went. { state: processing | sent, url? }. 404 not_found; 409 not_a_recorded_run | strava_reconnect; 422 strava_rejected; 503 strava_busy | strava_unavailable.', a => svc.sendRun(a.userId, a.id));

// Where Strava sends the member's browser back. Fixed sentences only: nothing from the address is shown.
const PAGES = {
  ok: [200, 'Strava is connected', 'Go back to the FitFlex app and send your run.', 'Strava imeunganishwa', 'Rudi kwenye app ya FitFlex utume run yako.'],
  declined: [200, 'Strava is not connected', 'Nothing was changed. You can close this page.', 'Strava haijaunganishwa', 'Hakuna kilichobadilika. Unaweza kufunga ukurasa huu.'],
  no_upload: [400, 'Strava is not connected', 'FitFlex needs the "Upload your activities" permission. Go back to the app and try again with it ticked.', 'Strava haijaunganishwa', 'FitFlex inahitaji ruhusa ya "Upload your activities". Rudi kwenye app ujaribu tena ukiwa umeiwekea tick.'],
  expired: [400, 'This link has expired', 'Go back to the FitFlex app and tap Connect Strava again.', 'Link hii imeisha muda', 'Rudi kwenye app ya FitFlex, kisha gusa Unganisha Strava tena.'],
  full: [503, 'Strava is not connected', 'FitFlex cannot connect more people to Strava right now. Please try again later.', 'Strava haijaunganishwa', 'FitFlex haiwezi kuunganisha watu zaidi na Strava kwa sasa. Jaribu tena baadaye.'],
  failed: [503, 'Strava is not connected', 'Strava did not answer as expected. Go back to the app and try again.', 'Strava haijaunganishwa', 'Strava haikujibu ilivyotarajiwa. Rudi kwenye app ujaribu tena.'],
};
const page = ([, title, body, titleSw, bodySw]) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>FitFlex</title>
<style>body{font-family:system-ui,sans-serif;max-width:420px;margin:12vh auto;padding:0 20px;color:#111}p{line-height:1.5}</style></head>
<body><h2>${title}</h2><p>${body}</p><div lang="sw"><h2>${titleSw}</h2><p>${bodySw}</p></div></body></html>`;

export const stravaCallback = {
  created, method: 'get', path: '/strava/callback',
  description: 'Public (STRAVA_SEND): Strava returns the member here after they answer. Trusts only the signed, 10-minute state. A page with fixed sentences.',
  onGuard: routeGuard('get', [on]),
  onRequest: async (req, res) => {
    let out;
    try { out = await svc.finish(req.query || {}); } catch (err) { console.error('[strava] callback failed:', err?.code ?? err?.name); out = { error: 'failed' }; }
    const shown = PAGES[out.error ?? 'ok'] ?? PAGES.failed;
    res.status(shown[0]);
    res.set?.({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    return res.send(page(shown));
  },
};
