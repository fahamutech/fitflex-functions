// Partner relationships P1 · the lists, who may do what, and how input is read (docs/partner-relationships.md). Pure.
import { textKey } from './gym-directory-rules.mjs';

export const PARTNER_TYPES = Object.freeze(['gym', 'trainer', 'vendor', 'hotel', 'insurer', 'corporate']);
export const STAGES = Object.freeze(['identified', 'contacted', 'engaged', 'meeting', 'evaluating', 'agreed', 'converted']);
export const DISPOSITIONS = Object.freeze(['open', 'on_hold', 'declined', 'disqualified']);
export const RESPONSES = Object.freeze(['none', 'no_answer', 'replied', 'call_back', 'interested', 'not_now', 'refused']);
export const DECLINE_REASONS = Object.freeze(['price_or_commission', 'does_not_want_app', 'with_competitor', 'too_small_or_seasonal', 'not_reachable', 'closing_or_moved', 'trust_or_payment', 'other']);
export const SOURCES = Object.freeze(['field_visit', 'referral', 'social_media', 'whatsapp', 'website_enquiry', 'directory_listing', 'member_request', 'import', 'self_registration', 'claim', 'existing_partner', 'other']);
export const PRIORITIES = Object.freeze(['high', 'normal', 'low']);
/** What a person can record. The rest of the kinds are written by the module itself. */
export const ACTIVITY_KINDS = Object.freeze(['call', 'visit', 'message', 'email', 'meeting', 'demo', 'note']);
export const CHANNELS = Object.freeze(['phone', 'whatsapp', 'sms', 'email', 'in_person', 'social_media', 'video', 'other']);
export const TASK_KINDS = Object.freeze(['call', 'visit', 'message', 'email', 'meeting', 'send_information', 'other']);
export const CONTACT_ROLES = Object.freeze(['owner', 'manager', 'reception', 'finance', 'other']);
/** Where FitFlex got a person's details. */
export const CONTACT_SOURCES = Object.freeze(['the_person', 'colleague', 'public_information', 'referral', 'fitflex_account', 'other']);
/** They answered, and it was not a refusal. */
export const ENGAGED_RESPONSES = Object.freeze(['replied', 'call_back', 'interested', 'not_now']);
const CHANNEL_OF = { call: 'phone', visit: 'in_person', email: 'email' };

// ── Who ─────────────────────────────────────────────────────────────────────
//   partner_relations          officer: own relationships and unassigned ones; contacts and notes of their own only
//   partner_relations_manage   manager: everyone's; assigns, reopens, erases
// Neither opens a gym, claim, KYC or money route, and none of those scopes opens this module.
export const RELATIONS = 'partner_relations';
export const RELATIONS_MANAGE = 'partner_relations_manage';
const holds = (c, scope) => c?.userType === 'admin' && (!c.portalUser || (Array.isArray(c.aclPermissions) && c.aclPermissions.includes(scope)));
export const mayManageRelations = c => holds(c, RELATIONS_MANAGE);
export const mayUseRelations = c => holds(c, RELATIONS) || holds(c, RELATIONS_MANAGE);
/** Working on it: seeing its contacts and notes, and changing it. */
export const mayWorkOn = (c, r) => mayManageRelations(c) || (holds(c, RELATIONS) && Boolean(r.officerId) && r.officerId === c.sub);
/** Seeing that it exists. */
export const maySee = (c, r) => mayWorkOn(c, r) || (holds(c, RELATIONS) && !r.officerId);

// ── Reading input. Errors name the field, never what was typed. ─────────────
export const fail = (error, status = 400, extra = {}) => ({ error, status, ...extra });
export const bad = (field, reason = 'invalid', extra = {}) => fail('invalid_field', 400, { field, reason, ...extra });
const LIMITS = { name: 160, areaText: 200, priorityReason: 300, sourceRef: 200, closeNote: 500, note: 2000, reason: 500, mayContactBasis: 200 };
/** Reads body[field] as text → { value } (null when empty) or an error. */
export function readText(body, field, { required = false } = {}) {
  const raw = body?.[field];
  if (raw !== undefined && raw !== null && typeof raw !== 'string') return bad(field);
  const value = (raw ?? '').replaceAll('\u0000', '').trim();
  if (!value) return required ? bad(field, 'required') : { value: null };
  return value.length > LIMITS[field] ? bad(field, 'too_long', { max: LIMITS[field] }) : { value };
}
export function readChoice(body, field, allowed, { required = false, fallback = null } = {}) {
  const v = body?.[field];
  if (v === undefined || v === null || v === '') return required ? bad(field, 'required', { allowed }) : { value: fallback };
  return allowed.includes(v) ? { value: v } : bad(field, 'invalid', { allowed });
}
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Today in Dar es Salaam (UTC+3, no daylight saving). */
export const todayEat = now => new Date(now.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
export function readDay(body, field, { from = null } = {}) {
  const v = body?.[field];
  if (v === undefined || v === null || v === '') return bad(field, 'required');
  if (typeof v !== 'string' || !DAY.test(v) || Number.isNaN(Date.parse(v)) || new Date(v).toISOString().slice(0, 10) !== v) return bad(field);
  return from && v < from ? bad(field, 'in_the_past') : { value: v };
}
export function readRequestId(body) {
  const v = body?.requestId;
  return typeof v === 'string' && /^[A-Za-z0-9-]{8,80}$/.test(v) ? { value: v } : bad('requestId', v ? 'invalid' : 'required');
}
export const readVersion = body => (Number.isInteger(body?.version) && body.version > 0 ? { value: body.version } : bad('version', body?.version ? 'invalid' : 'required'));
/** Runs readers in order: { field: value, … } or the first error. */
export function readAll(readers) {
  const out = {};
  for (const [field, r] of Object.entries(readers)) { if (r.error) return r; out[field] = r.value; }
  return { fields: out };
}
export const nameKeyOf = name => (name ? textKey(name) || null : null);

/** Follow-ups that mean reaching out to someone. */
export const REACHES_OUT = Object.freeze(TASK_KINDS.filter(k => k !== 'other'));

/** A Tanzanian or international number in +255… form. */
export function readPhone(body) {
  const v = body?.phone;
  if (v === undefined || v === null || v === '') return { value: null };
  if (typeof v !== 'string') return bad('phone');
  const d = v.replace(/[\s().-]/g, '').replace(/^00/, '+');
  const full = /^0[67]\d{8}$/.test(d) ? `+255${d.slice(1)}` : /^255\d{9}$/.test(d) ? `+${d}` : d;
  return /^\+[1-9]\d{7,14}$/.test(full) ? { value: full } : bad('phone');
}
export function readEmail(body) {
  const v = body?.email;
  if (v === undefined || v === null || v === '') return { value: null };
  return typeof v === 'string' && v.length <= 200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) ? { value: v.trim().toLowerCase() } : bad('email');
}
export function readContact(body) {
  const read = readAll({
    role: readChoice(body, 'role', CONTACT_ROLES, { required: true }), name: readText(body, 'name', { required: true }), phone: readPhone(body), email: readEmail(body),
    preferredLanguage: readChoice(body, 'preferredLanguage', ['en', 'sw']), mayContact: readChoice(body, 'mayContact', ['yes', 'no', 'unknown'], { fallback: 'unknown' }), mayContactBasis: readText(body, 'mayContactBasis'),
    source: readChoice(body, 'source', CONTACT_SOURCES, { required: true }),
  });
  if (read.error) return read;
  // "Yes, you may contact me" is something somebody said somewhere: write down where.
  return read.fields.mayContact === 'yes' && !read.fields.mayContactBasis ? bad('mayContactBasis', 'required') : read;
}
export function readActivity(body, now) {
  const kind = readChoice(body, 'kind', ACTIVITY_KINDS, { required: true });
  if (kind.error) return kind;
  const at = body.at === undefined || body.at === null || body.at === '' ? now : new Date(body.at);
  if (typeof body.at === 'number' || Number.isNaN(+at)) return bad('at');
  if (+at > +now + 5 * 60_000) return bad('at', 'in_the_future');
  return readAll({
    kind, at: { value: at }, note: readText(body, 'note', { required: kind.value === 'note' }), responseStatus: kind.value === 'note' ? { value: null } : readChoice(body, 'responseStatus', RESPONSES.filter(r => r !== 'none')),
    channel: kind.value === 'note' ? { value: null } : readChoice(body, 'channel', CHANNELS, { required: kind.value === 'message', fallback: CHANNEL_OF[kind.value] ?? null }),
  });
}

/** Is a move between two stages plain (one step forward), or one that needs a reason? null when it is not a move. */
export function stageMove(from, to) {
  const d = STAGES.indexOf(to) - STAGES.indexOf(from);
  return d === 0 ? null : { back: d < 0, needsReason: d !== 1 && to !== 'converted' };
}

/** none | partial | full, or not_applicable when nothing can be counted. */
export function conversionOf({ linked, activated, knownBranches }) {
  const total = Math.max(linked, linked ? knownBranches ?? 0 : 0);
  return { total, activated, state: !total ? 'not_applicable' : activated >= total ? 'full' : activated ? 'partial' : 'none' };
}
