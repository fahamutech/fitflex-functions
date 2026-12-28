// Website intake — stores the public website's lead forms and button counts in this backend's Postgres, so the
// website no longer needs its own Supabase project. Dormant: the routes answer 404 feature_disabled until
// WEBSITE_INTAKE is on (functions/website-intake.mjs). docs: WEBSITE_INTAKE.md.
//
// A lead keeps what the person typed, a salted hash of their address (for the rate limit, never the address),
// the user agent and the page. A button count keeps only { event, label, page, lang }.
import { randomUUID, createHash } from 'node:crypto';
import { validateLead, validateSiteEvent, leadAlertText, appLinkText, LEAD_RATE, LEAD_MAX_BYTES } from '../shared/website-intake.mjs';

const fail = (error, status) => ({ error, status });
/** The app-link outcome in the website's words: accepted | duplicate | failed. */
export const smsAnswer = note => (note === 'sms_sent' ? 'accepted' : note === 'sms_skipped_duplicate' ? 'duplicate' : 'failed');

/**
 * @param {{ db: import('knex').Knex, sms?: { send: Function }, fetchImpl?: Function, now?: () => Date, env?: object }} deps
 *   `sms` is the shared SMS service (category app_link); `fetchImpl` posts the team alert.
 */
export function createWebsiteIntakeService({ db, sms = null, fetchImpl = globalThis.fetch, now = () => new Date(), env = process.env }) {
  const salt = () => String(env.WEBSITE_LEAD_IP_SALT || 'fitflex-website');
  const ipHashOf = ip => createHash('sha256').update(`${ip || 'unknown'}|${salt()}`).digest('hex');

  async function alert(lead) {
    const url = String(env.WEBSITE_LEAD_ALERT_WEBHOOK || '').trim();
    if (!url || typeof fetchImpl !== 'function') return 'alert_not_configured';
    try {
      const r = await fetchImpl(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: leadAlertText(lead) }), signal: AbortSignal.timeout(5000),
      });
      return r?.ok ? 'alert_sent' : `alert_failed_${r?.status ?? 'x'}`;
    } catch { return 'alert_failed'; }
  }

  async function sendAppLink(phone, lang, at) {
    if (!sms) return 'sms_not_configured';
    const text = appLinkText(lang, String(env.WEBSITE_APP_LINK || '').trim() || undefined);
    // One app-link text per number per day (Africa/Dar_es_Salaam day is close enough to the UTC date for this).
    const dedupeKey = `app_link:${phone}:${at.toISOString().slice(0, 10)}`;
    try {
      const out = await sms.send({ category: 'app_link', text, recipients: [{ phone, dedupeKey }], maxAttempts: 1 });
      const r = out?.results?.[0];
      if (r?.outcome === 'sent') return 'sms_sent';
      return r?.reason === 'duplicate' ? 'sms_skipped_duplicate' : `sms_${r?.outcome || 'failed'}${r?.reason ? `_${r.reason}` : ''}`;
    } catch { return 'sms_failed'; }
  }

  /**
   * A lead form from the website.
   * @returns {{ ok: true, id?: string } | { error: string, status: number }}  A bot (honeypot) gets { ok: true } and nothing is stored.
   */
  async function submitLead({ body, rawSize = 0, ip = null, userAgent = null }) {
    if (rawSize > LEAD_MAX_BYTES) return fail('too_large', 413);
    const checked = validateLead(body);
    if (checked.honeypot) return { ok: true };
    if (checked.error) return fail(checked.error, checked.status);
    const at = now();
    const ipHash = ipHashOf(ip);
    const since = new Date(at.getTime() - LEAD_RATE.windowMinutes * 60_000);
    const [{ n }] = await db('WebsiteLead').where({ ipHash }).andWhere('createdAt', '>=', since).count({ n: '*' });
    if (Number(n) >= LEAD_RATE.max) return fail('rate_limited', 429);

    const v = checked.value;
    const id = randomUUID();
    await db('WebsiteLead').insert({
      id, type: v.type, fields: JSON.stringify(v.fields), lang: v.lang, name: v.name, phone: v.phone, email: v.email,
      page: v.page, ipHash, userAgent: userAgent ? String(userAgent).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 300) : null,
      submittedAt: v.submittedAt, status: 'new', source: 'website', createdAt: at, updatedAt: at,
    });
    const notes = [await alert({ id, type: v.type, fields: v.fields, page: v.page, lang: v.lang })];
    let smsNote = null;
    if (v.type === 'sms_link' && v.phone) { smsNote = await sendAppLink(v.phone, v.lang, at); notes.push(smsNote); }
    await db('WebsiteLead').where({ id }).update({ alertStatus: notes.join(','), updatedAt: now() });
    // The website's app-link form says "sent" only for accepted, "already sent today" for duplicate, and asks the
    // visitor to try again otherwise (src/assets/js/site.js in the website repository).
    if (smsNote) return { ok: true, id, sms: smsAnswer(smsNote) };
    return { ok: true, id };
  }

  /** A button count. Anything that does not pass is ignored quietly; nothing about the visitor is stored. */
  async function recordEvent({ body }) {
    const row = validateSiteEvent(body);
    if (!row) return { stored: false };
    await db('WebsiteEvent').insert({ ...row, createdAt: now() });
    return { stored: true };
  }

  return { submitLead, recordEvent, ipHashOf };
}
