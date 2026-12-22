// Website intake — the rules for what the public website (www.fitflex.africa) may send this backend:
// its six lead forms and its button counts. Pure functions only, so they can be checked without a database.
// Ported from the website's Supabase Edge Functions (website-lead, website-event) so both systems answer the same way.
// docs: WEBSITE_INTAKE.md.

export const LEAD_TYPES = Object.freeze(['gym_application', 'trainer_application', 'vendor_interest', 'business_call', 'contact', 'sms_link']);
export const LEAD_STATUSES = Object.freeze(['new', 'contacted', 'qualified', 'won', 'lost', 'spam']);
export const SITE_EVENTS = Object.freeze(['get_app', 'sign_in', 'choose_pass', 'store_click', 'form_sent']);
export const LEAD_MAX_BYTES = 16_000;
export const EVENT_MAX_BYTES = 600;
export const LEAD_MAX_FIELDS = 40;
/** At most this many leads from one (hashed) address in the window; the same allowance the Supabase function had. */
export const LEAD_RATE = Object.freeze({ windowMinutes: 10, max: 5 });

/** Origins the button counter accepts by default: the site itself and its Cloudflare Pages preview addresses. */
export const DEFAULT_SITE_ORIGINS = Object.freeze(['https://www.fitflex.africa', 'https://fitflex.africa', 'https://*.fitflex-website.pages.dev']);

/** One line of plain text: control characters become spaces, trimmed, cut to max. */
export function clean(v, max = 2000) {
  return String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

/** A Tanzanian mobile number in +255 form, or null. Accepts 255…, 0… and the bare 9 digits. */
export function normalisePhone(raw) {
  const d = String(raw ?? '').replace(/\D/g, '');
  if (/^255\d{9}$/.test(d)) return `+${d}`;
  if (/^0\d{9}$/.test(d)) return `+255${d.slice(1)}`;
  if (/^\d{9}$/.test(d)) return `+255${d}`;
  return null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Checks a lead form body { type, fields, page, lang, submittedAt }.
 * → { honeypot: true } for a bot (answer success, store nothing),
 *   { error, status } for a body to refuse,
 *   { value } with the row to store otherwise (no id, address hash or timestamps).
 */
export function validateLead(body) {
  const type = clean(body?.type, 40);
  if (!LEAD_TYPES.includes(type)) return { error: 'bad_type', status: 400 };
  const inFields = body?.fields && typeof body.fields === 'object' && !Array.isArray(body.fields) ? body.fields : {};
  // Bots fill the hidden "website" field.
  if (clean(inFields.website)) return { honeypot: true };
  const fields = {};
  for (const [k, v] of Object.entries(inFields).slice(0, LEAD_MAX_FIELDS)) {
    if (k === 'website') continue;
    const key = clean(k, 60);
    if (key) fields[key] = clean(v);
  }
  const phone = fields.phone ? normalisePhone(fields.phone) : null;
  if (fields.phone && !phone) return { error: 'bad_phone', status: 422 };
  if (phone) fields.phone = phone;
  const email = fields.email && EMAIL.test(fields.email) ? fields.email.toLowerCase() : null;
  if (fields.email && !email) return { error: 'bad_email', status: 422 };
  if (email) fields.email = email;
  if (type === 'sms_link' && !phone) return { error: 'phone_required', status: 422 };
  if (type !== 'sms_link' && fields.consent !== 'yes') return { error: 'consent_required', status: 422 };
  const lang = body?.lang === 'sw' ? 'sw' : 'en';
  const name = fields.name || fields.full_name || fields.owner_name || fields.name_role || fields.contact_name
    || fields.business_name || fields.gym_name || fields.company || null;
  const submitted = Date.parse(body?.submittedAt);
  return {
    value: {
      type, fields, lang,
      name: name ? clean(name, 200) : null,
      phone, email,
      page: clean(body?.page, 200) || null,
      submittedAt: Number.isFinite(submitted) ? new Date(submitted) : null,
    },
  };
}

/** Checks a button count { event, label, page, lang } → the row to store, or null to ignore it quietly. */
export function validateSiteEvent(body) {
  const event = clean(body?.event, 20);
  if (!SITE_EVENTS.includes(event)) return null;
  const label = clean(body?.label, 40).toLowerCase().replace(/[^a-z0-9_]/g, '');
  const rawPage = clean(body?.page, 120).split(/[?#]/)[0];
  return { event, label, page: rawPage.startsWith('/') ? rawPage : '', lang: body?.lang === 'sw' ? 'sw' : 'en' };
}

/**
 * The origins allowed to send button counts: WEBSITE_ORIGINS (comma-separated) or the defaults.
 * An entry "https://*.example.pages.dev" allows every preview address under it.
 */
export function siteOrigins(env = process.env) {
  const raw = String(env.WEBSITE_ORIGINS ?? '').split(',').map(s => s.trim()).filter(Boolean);
  return raw.length ? raw : [...DEFAULT_SITE_ORIGINS];
}
export function originAllowed(origin, allowed = siteOrigins()) {
  const o = String(origin ?? '').trim().toLowerCase();
  if (!/^https:\/\/[a-z0-9.-]+$/.test(o)) return false;
  return allowed.some((entry) => {
    const a = entry.toLowerCase();
    if (!a.includes('*.')) return a === o;
    const [head, tail] = a.split('*.');
    const rest = o.slice(head.length);
    return o.startsWith(head) && rest.endsWith(`.${tail}`) && /^[a-z0-9-]+$/.test(rest.slice(0, -(tail.length + 1)));
  });
}

// The alert the team gets for each new lead (Slack-style { text }): a heading per form, the details to act on, then where it came from.
const LABELS = {
  gym_application: [':weight_lifter: New gym application', 'gym_name'],
  trainer_application: [':stopwatch: New trainer application', 'full_name'],
  vendor_interest: [':package: New vendor interest', 'business_name'],
  business_call: [':office: New business enquiry', 'company'],
  contact: [':speech_balloon: New contact message', 'topic'],
  sms_link: [':iphone: App link requested', 'phone'],
};
const FIELD_NAMES = {
  gym_name: 'Gym', owner_name: 'Owner', area: 'Area', city: 'City', members: 'Members',
  full_name: 'Name', specialty: 'Specialty', current_gyms: 'Trains at',
  business_name: 'Business', category: 'Category', sells_today: 'Sells today',
  company: 'Company', name_role: 'Contact', staff: 'Staff', sector: 'Sector',
  name: 'Name', topic: 'Topic', reach: 'Reply by', message: 'Message',
  phone: 'Phone', email: 'Email',
};
export function leadAlertText({ id, type, fields, page, lang }) {
  const [heading, titleKey] = LABELS[type] ?? ['New website lead', 'name'];
  const title = fields?.[titleKey] || '';
  const lines = Object.entries(FIELD_NAMES)
    .filter(([k]) => fields?.[k] && k !== titleKey)
    .map(([k, label]) => `*${label}:* ${String(fields[k]).slice(0, k === 'message' ? 500 : 120)}`);
  lines.push(`_From ${page || 'the website'} · ${lang === 'sw' ? 'Kiswahili' : 'English'} · lead ${String(id).slice(0, 8)}_`);
  return `${heading}${title ? `: ${title}` : ''}\n${lines.join('\n')}`;
}

/** The text sent for an "sms_link" lead. */
export function appLinkText(lang, link = 'https://www.fitflex.africa/app/') {
  return lang === 'sw' ? `Pakua programu ya FitFlex Africa: ${link}` : `Get the FitFlex Africa app: ${link}`;
}
