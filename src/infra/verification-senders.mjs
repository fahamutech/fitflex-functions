// Identity V2 · I6a — how a FitFlex verification code reaches a person.
//
// Nothing is sent unless a provider is named in the environment; a deploy on
// its own never starts sending (or paying for) messages.
//   VERIFICATION_SMS_PROVIDER    'beem' | 'fake' (never in production)
//   VERIFICATION_EMAIL_PROVIDER  'resend' | 'mailgun' | 'fake' (never in production)
// Credentials come from the environment only.
//
// Two kinds of email use this. emailSender() carries what a person is waiting
// for: codes, and an invitation somebody just sent. noticeEmailSender() carries
// what jobs send by themselves (organisation reminders, statements, event and
// alert emails); with a real provider it stays off until EMAIL_NOTICES=true, so
// switching codes on never starts those.
import { beemSend, beemSettings } from '../integrations/sms/beem.mjs';

const IS_PROD = () => process.env.NODE_ENV === 'production';

/** What the 'fake' providers "sent", for tests and local development. */
export const fakeOutbox = [];

const fake = channel => ({
  configured: true,
  send: async (to, message) => { fakeOutbox.push({ channel, to, ...message }); return { ok: true }; },
});
const notConfigured = { configured: false, send: async () => ({ ok: false, error: 'not_configured' }) };

/**
 * Beem Africa SMS (decision of 2 Oct 2026), through the shared Beem client
 * (src/integrations/sms/beem.mjs). BEEM_API_KEY / BEEM_SECRET_KEY, and the
 * sender name registered with Beem in VERIFICATION_SMS_SENDER_ID (or
 * BEEM_SENDER_ID, the one reminders and campaigns use).
 */
function beemSms() {
  const settings = beemSettings();
  const sender = process.env.VERIFICATION_SMS_SENDER_ID || process.env.BEEM_SENDER_ID;
  if (!settings || !sender) return notConfigured;
  return {
    configured: true,
    send: async (to, { text }) => {
      const r = await beemSend({ ...settings, sender, text, to: [to] });
      // Beem's request id / refusal code let a delivery be traced in the Beem dashboard. Never the code or credentials.
      if (r.ok) return { ok: true, requestId: r.requestId ?? null };
      console.warn('[verification] SMS not sent:', r.error, r.code ?? '', r.message ?? '');
      return { ok: false, error: r.error, ...(r.code != null ? { providerCode: r.code } : {}) };
    },
  };
}

// A value pasted into a server's settings can arrive with spaces, a line break or quotes around it.
const setting = name => String(process.env[name] ?? '').trim().replace(/^(["'])(.*)\1$/s, '$2').trim();

/**
 * Mailgun email (decision of 2 Oct 2026). MAILGUN_API_KEY and MAILGUN_DOMAIN;
 * MAILGUN_API_URL for the EU region (https://api.eu.mailgun.net);
 * VERIFICATION_EMAIL_FROM to change the sender shown, and
 * VERIFICATION_EMAIL_REPLY_TO where a reply goes (the support mailbox).
 */
function mailgunEmail() {
  const apiKey = setting('MAILGUN_API_KEY');
  const domain = setting('MAILGUN_DOMAIN');
  if (!apiKey || !domain) return notConfigured;
  const apiUrl = (setting('MAILGUN_API_URL') || 'https://api.mailgun.net').replace(/\/+$/, '');
  const from = setting('VERIFICATION_EMAIL_FROM') || `FitFlex <no-reply@${domain}>`;
  const replyTo = setting('VERIFICATION_EMAIL_REPLY_TO') || 'support@fitflex.africa';
  return {
    configured: true,
    send: async (to, { subject, text, html }) => {
      try {
        const response = await fetch(`${apiUrl}/v3/${domain}/messages`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Authorization: `Basic ${Buffer.from(`api:${apiKey}`).toString('base64')}`,
          },
          body: new URLSearchParams({
            from, to, subject, text, ...(html ? { html } : {}),
            'h:Reply-To': replyTo,
            // Nothing in these emails is followed: no open pixel, no rewritten links.
            'o:tracking': 'no',
          }).toString(),
        });
        if (!response.ok) console.warn('[verification] email not accepted:', response.status);
        return response.ok ? { ok: true } : { ok: false, error: 'provider_rejected' };
      } catch (err) {
        console.warn('[verification] email send failed:', err?.message);
        return { ok: false, error: 'provider_unreachable' };
      }
    },
  };
}

/**
 * Resend email (the owner's choice of 30 Dec 2026, instead of Mailgun).
 * RESEND_API_KEY: a "Sending access" key limited to the sending domain, so it
 * can send and read nothing. RESEND_DOMAIN: the domain verified in Resend.
 * VERIFICATION_EMAIL_FROM / _REPLY_TO as for Mailgun. Open and click tracking
 * are settings of the domain in Resend, off unless switched on there.
 */
function resendEmail() {
  const apiKey = setting('RESEND_API_KEY');
  const domain = setting('RESEND_DOMAIN');
  if (!apiKey || !domain) return notConfigured;
  const from = setting('VERIFICATION_EMAIL_FROM') || `FitFlex <no-reply@${domain}>`;
  const replyTo = setting('VERIFICATION_EMAIL_REPLY_TO') || 'support@fitflex.africa';
  return {
    configured: true,
    send: async (to, { subject, text, html }) => {
      try {
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'User-Agent': 'fitflex-backend', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ from, to: [to], subject, text, ...(html ? { html } : {}), reply_to: replyTo }),
        });
        if (response.ok) return { ok: true };
        // The reason's name (e.g. daily_quota_exceeded) tells a full quota from a wrong key. Never the address or the code.
        const reason = (await response.json().catch(() => null))?.name;
        console.warn('[verification] email not accepted:', response.status, typeof reason === 'string' ? reason.slice(0, 60) : '');
        return { ok: false, error: 'provider_rejected' };
      } catch (err) {
        console.warn('[verification] email send failed:', err?.message);
        return { ok: false, error: 'provider_unreachable' };
      }
    },
  };
}

export function smsSender() {
  const provider = String(process.env.VERIFICATION_SMS_PROVIDER || '').trim().toLowerCase();
  if (provider === 'beem') return beemSms();
  if (provider === 'fake' && !IS_PROD()) return fake('sms');
  return notConfigured;
}

export function emailSender() {
  const provider = String(process.env.VERIFICATION_EMAIL_PROVIDER || '').trim().toLowerCase();
  if (provider === 'resend') return resendEmail();
  if (provider === 'mailgun') return mailgunEmail();
  if (provider === 'fake' && !IS_PROD()) return fake('email');
  return notConfigured;
}

/** Emails that jobs send by themselves. Off with a real provider until EMAIL_NOTICES=true. */
export function noticeEmailSender() {
  const provider = setting('VERIFICATION_EMAIL_PROVIDER').toLowerCase();
  if (provider !== 'fake' && setting('EMAIL_NOTICES').toLowerCase() !== 'true') return notConfigured;
  return emailSender();
}
