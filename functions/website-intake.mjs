// Website intake — the public website's (www.fitflex.africa) lead forms and button counts, moved here from the
// website's own Supabase project so every FitFlex surface uses one backend. Both routes are public (no session) and
// answer 404 feature_disabled until WEBSITE_INTAKE is on. Rules: src/shared/website-intake.mjs; docs: WEBSITE_INTAKE.md.
import '../src/bootstrap/init.mjs';
import { routeGuard } from '../src/shared/route-guard.mjs';
import { requireWebsiteIntake } from '../src/shared/feature-flags.mjs';
import { clientAddress } from '../src/shared/client-address.mjs';
import { originAllowed, EVENT_MAX_BYTES } from '../src/shared/website-intake.mjs';
import { websiteIntakeService as svc } from '../src/bootstrap/services.mjs';

const created = new Date().toISOString();
/** The unread request body as text, or '' when it is longer than max, already read, or not text. */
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

export const websiteLead = {
  created, method: 'post', path: '/website/leads',
  description: 'Public, no session (WEBSITE_INTAKE on, else 404 feature_disabled): one website form. Body: { type: gym_application|trainer_application|vendor_interest|business_call|contact|sms_link, fields: { …, phone?, email?, consent: "yes" (all but sms_link), website (hidden honeypot, must be empty) }, page?, lang?: en|sw, submittedAt? } → 200 { ok: true, id } (sms_link adds sms: accepted | duplicate | failed). 400 bad_type, 413 too_large (over 16 000 characters), 422 bad_phone | bad_email | phone_required | consent_required, 429 rate_limited (5 per 10 minutes per address). A filled honeypot answers { ok: true } and stores nothing. Each lead posts an alert to WEBSITE_LEAD_ALERT_WEBHOOK when set; sms_link also texts the app link (SMS category app_link, once a day per number).',
  onGuard: routeGuard('post', [requireWebsiteIntake]),
  onRequest: async (req, res) => {
    const out = await svc.submitLead({ body: req.body, rawSize: sizeOf(req.body), ip: clientAddress(req), userAgent: req.headers?.['user-agent'] ?? null });
    if (out.error) return res.status(out.status).json({ error: out.error });
    return res.status(200).json(out);
  },
};

export const websiteEvent = {
  created, method: 'post', path: '/website/events',
  description: 'Public, no session (WEBSITE_INTAKE on, else 404 feature_disabled): count one button use on the website. Body: { event: get_app|sign_in|choose_pass|store_click|form_sent, label?, page?, lang? } → always 204. Counted only when the Origin is the website or one of its preview addresses (WEBSITE_ORIGINS); stores { event, label, page, lang } and nothing about the visitor.',
  onGuard: routeGuard('post', [requireWebsiteIntake]),
  onRequest: async (req, res) => {
    res.set?.('Cache-Control', 'no-store');
    if (originAllowed(req.headers?.origin)) {
      // The website sends text/plain (a "simple" request, so no preflight); the server's JSON parser leaves that body
      // unread, so it is read here, at most EVENT_MAX_BYTES. A JSON body (application/json) arrives parsed.
      let body = req.body;
      const parsed = body && typeof body === 'object' && Object.keys(body).length > 0;
      if (!parsed) body = await readSmallText(req, EVENT_MAX_BYTES).then(t => { try { return t ? JSON.parse(t) : null; } catch { return null; } });
      if (body && sizeOf(body) <= EVENT_MAX_BYTES) {
        try { await svc.recordEvent({ body }); } catch { /* a count is never worth an error to the visitor */ }
      }
    }
    return res.status(204).end();
  },
};
