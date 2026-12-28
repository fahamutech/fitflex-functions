// Acquisition gateway — the rules behind the one permanent install link (www.fitflex.africa/join): which store
// addresses the team may save, what the /join page may send, what a signed-in person may say about how they heard of
// FitFlex, and when a TestFlight build is close to expiring. Pure functions only (no database, no clock of their own).
// docs: ACQUISITION_GATEWAY.md.
import { originAllowed } from './website-intake.mjs';

// ── Store addresses (the open-redirect defence) ───────────────────────────────────────────────────────────────────
// The /join page sends visitors wherever this backend says. So an address is saved, and served, only when it is
// provably the FitFlex page on Google Play, a TestFlight public link, or an App Store page. Checked on save AND on read.

export const DEFAULT_ANDROID_APP_ID = 'com.fitflexafrica.mobile';
export const androidAppId = (env = process.env) => String(env.ANDROID_APP_ID ?? '').trim() || DEFAULT_ANDROID_APP_ID;
/**
 * The FitFlex page on Google Play: the address the single config row starts with (Android available from the moment
 * the gateway is switched on). The migration writes the same address as a literal; a spec keeps the two equal.
 */
export const DEFAULT_ANDROID_URL = `https://play.google.com/store/apps/details?id=${DEFAULT_ANDROID_APP_ID}`;

/**
 * FitFlex's App Store Connect app id (fitflex-mobile/docs/ios-testflight-ci.md). An App Store address is accepted only
 * for this app: without it any app's page on apps.apple.com would pass and the install link could be pointed at it.
 */
export const DEFAULT_IOS_APP_STORE_ID = '6828055385';
export const iosAppStoreId = (env = process.env) => {
  const v = String(env.IOS_APP_STORE_ID ?? '').trim();
  return /^\d{6,12}$/.test(v) ? v : DEFAULT_IOS_APP_STORE_ID;   // a setting that is not an app id is ignored, never widened
};

export const URL_FIELDS = Object.freeze(['androidUrl', 'iosTestflightUrl', 'iosAppStoreUrl']);
export const IOS_CHANNELS = Object.freeze(['testflight', 'app_store', 'none']);
export const URL_MAX_LENGTH = 300;
/** Play query keys allowed next to `id` (language, country and the Play install referrer). */
const PLAY_QUERY_KEYS = Object.freeze(['id', 'hl', 'gl', 'referrer']);
const TESTFLIGHT_PATH = /^\/join\/[A-Za-z0-9]{6,16}$/;
// [/cc]/app/[name/]id<digits>. EXACTLY the rule the website applies before it sends anyone to the address
// (fitflex-website store-links.mjs and src/assets/js/join.js): the optional name is lower-case letters, digits and
// hyphens, the form Apple itself writes (fitflex-africa). Anything wider would be saved here and then silently
// refused by the page. No upper case, no . _ ~, no percent-escapes.
const APP_STORE_PATH = /^(?:\/[a-z]{2})?\/app\/(?:[a-z0-9-]+\/)?id(\d{6,12})$/;

/** https, the exact host, no sign-in part, no port, nothing a browser would quietly rewrite. → URL or null. */
function strictHttps(raw, host) {
  if (typeof raw !== 'string' || raw.length > URL_MAX_LENGTH) return null;
  // Whitespace and control characters are dropped by URL parsers and a backslash is read as a slash: refuse them outright.
  if (/[\s\u0000-\u001f\u007f\\]/.test(raw)) return null;
  // The address must be written as https://<host> followed by a path, query or nothing: no user@, no :port, no other host.
  if (!raw.toLowerCase().startsWith(`https://${host}`) || !/^[/?#]?$/.test(raw.charAt(`https://${host}`.length))) return null;
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' || u.hostname !== host || u.host !== host) return null;
  if (u.username || u.password || u.port) return null;
  return u;
}

const CHECKS = {
  androidUrl(raw, env) {
    const u = strictHttps(raw, 'play.google.com');
    if (!u || u.hash || u.pathname !== '/store/apps/details') return null;
    const keys = [...u.searchParams.keys()];
    if (keys.some(k => !PLAY_QUERY_KEYS.includes(k)) || new Set(keys).size !== keys.length) return null;
    return u.searchParams.get('id') === androidAppId(env) ? u : null;
  },
  iosTestflightUrl(raw) {
    const u = strictHttps(raw, 'testflight.apple.com');
    return u && !u.search && !u.hash && !raw.includes('?') && !raw.includes('#') && TESTFLIGHT_PATH.test(u.pathname) ? u : null;
  },
  // TestFlight public links carry a join code Apple makes up, and FitFlex's does not exist yet, so the code cannot be
  // pinned to the app the way the two store pages are: the host and the shape of the path are all that can be checked.
  iosAppStoreUrl(raw, env) {
    const u = strictHttps(raw, 'apps.apple.com');
    // Nothing after the path: no query string at all (none is needed), no fragment.
    if (!u || u.search || u.hash || raw.includes('?') || raw.includes('#')) return null;
    // The path as it was typed must already be in that shape (no /./ or other form a parser would tidy into it).
    if (raw.slice('https://apps.apple.com'.length) !== u.pathname) return null;
    const m = APP_STORE_PATH.exec(u.pathname);
    return m && m[1] === iosAppStoreId(env) ? u : null;
  },
};

/**
 * One store address.
 *   '' / null / undefined → { value: null }            (clears the address)
 *   a good address        → { value: '<normalised>' }
 *   anything else         → { error: 'invalid_url', status: 400, field }
 */
export function validateStoreUrl(field, raw, env = process.env) {
  if (!URL_FIELDS.includes(field)) throw new Error(`unknown store address field: ${field}`);
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return { value: null };
  const u = CHECKS[field](typeof raw === 'string' ? raw.trim() : raw, env);
  // The address as it will be SAVED (URL normalisation can lengthen it) must fit too: the column has the same limit.
  return u && u.href.length <= URL_MAX_LENGTH ? { value: u.href } : { error: 'invalid_url', status: 400, field };
}

/** The address if it (still) passes, else null. Used on every public read. */
export const safeStoreUrl = (field, raw, env = process.env) => (raw ? validateStoreUrl(field, raw, env).value ?? null : null);

// ── Distribution config ───────────────────────────────────────────────────────────────────────────────────────────

export const CONFIG_ID = 'default';
export const CONFIG_AUDIT_TARGET = 'AppDistributionConfig:default';
export const CONFIG_AUDIT_ACTION = 'app_distribution.update';
export const TEXT_MAX = 600;
export const BUILD_LABEL_MAX = 40;
const TEXT_FIELDS = ['maintenanceEn', 'maintenanceSw', 'iosInstructionsEn', 'iosInstructionsSw'];
const BOOL_FIELDS = ['androidAvailable', 'iosAvailable'];
const TIME_FIELDS = ['lastVerifiedAt', 'testflightBuildExpiresAt'];
/** What PUT /admin/app-distribution may change. */
export const CONFIG_EDITABLE = Object.freeze([
  'androidUrl', 'androidAvailable', 'iosTestflightUrl', 'iosAppStoreUrl', 'iosChannel', 'iosAvailable',
  ...TEXT_FIELDS, 'lastVerifiedAt', 'testflightBuildLabel', 'testflightBuildExpiresAt',
]);

const bad = field => ({ error: 'invalid_field', status: 400, field });
const iso = v => (v == null ? null : new Date(v).toISOString());
/** Multi-line text: control characters other than new lines go, trimmed. */
const tidyText = v => String(v).replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();

/**
 * Checks the editable part of a PUT body. → { patch } with only the keys that were sent, normalised,
 * or { error: 'invalid_url' | 'invalid_date' | 'invalid_field', status: 400, field }. A cleared text, address or
 * time is null (or '').
 */
export function validateConfigPatch(body, env = process.env) {
  const patch = {};
  for (const key of CONFIG_EDITABLE) {
    const v = body?.[key];
    if (v === undefined) continue;
    if (URL_FIELDS.includes(key)) {
      if (v !== null && typeof v !== 'string') return { error: 'invalid_url', status: 400, field: key };
      const checked = validateStoreUrl(key, v, env);
      if (checked.error) return checked;
      patch[key] = checked.value;
    } else if (BOOL_FIELDS.includes(key)) {
      if (typeof v !== 'boolean') return bad(key);
      patch[key] = v;
    } else if (key === 'iosChannel') {
      if (!IOS_CHANNELS.includes(v)) return bad(key);
      patch[key] = v;
    } else if (TIME_FIELDS.includes(key)) {
      if (v === null || v === '') { patch[key] = null; continue; }
      // An ISO-8601 time (the portal sends UTC, e.g. 2027-03-15T20:59:59.000Z).
      const t = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(v.trim()) ? Date.parse(v.trim()) : NaN;
      if (!Number.isFinite(t)) return { error: 'invalid_date', status: 400, field: key };
      patch[key] = new Date(t).toISOString();
    } else {
      if (v !== null && typeof v !== 'string') return bad(key);
      const text = v === null ? '' : tidyText(v);
      if (text.length > (key === 'testflightBuildLabel' ? BUILD_LABEL_MAX : TEXT_MAX)) return bad(key);
      patch[key] = text || null;
    }
  }
  return { patch };
}

/** A platform cannot be switched on without the address it sends people to. → null when fine. */
export function availabilityProblem(config) {
  const missing = field => ({ error: 'channel_url_missing', status: 400, field });
  if (config.androidAvailable && !config.androidUrl) return missing('androidUrl');
  if (config.iosAvailable) {
    if (config.iosChannel === 'testflight') return config.iosTestflightUrl ? null : missing('iosTestflightUrl');
    if (config.iosChannel === 'app_store') return config.iosAppStoreUrl ? null : missing('iosAppStoreUrl');
    return missing('iosChannel');
  }
  return null;
}

/**
 * What the /join page (anyone) may see. Never the build expiry, who changed it, or the iOS address that is not in use.
 * An address is given only for a platform that is switched on AND whose stored address still passes the check;
 * a platform whose address no longer passes is reported as not available.
 */
export function publicDistribution(config, env = process.env) {
  const androidUrl = config?.androidAvailable ? safeStoreUrl('androidUrl', config.androidUrl, env) : null;
  const channel = IOS_CHANNELS.includes(config?.iosChannel) ? config.iosChannel : 'none';
  const iosField = channel === 'testflight' ? 'iosTestflightUrl' : channel === 'app_store' ? 'iosAppStoreUrl' : null;
  const iosUrl = config?.iosAvailable && iosField ? safeStoreUrl(iosField, config[iosField], env) : null;
  return {
    enabled: true,
    version: Number(config?.version ?? 0),
    android: { available: Boolean(androidUrl), url: androidUrl },
    ios: { available: Boolean(iosUrl), channel, url: iosUrl, beta: channel === 'testflight' },
    maintenance: { en: config?.maintenanceEn || null, sw: config?.maintenanceSw || null },
    iosInstructions: { en: config?.iosInstructionsEn || null, sw: config?.iosInstructionsSw || null },
    verifiedAt: iso(config?.lastVerifiedAt),
  };
}
export const DISABLED_DISTRIBUTION = Object.freeze({ enabled: false });

// ── TestFlight build expiry ───────────────────────────────────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;
export const EXPIRY_THRESHOLDS = Object.freeze([30, 14, 7]);

/** { daysLeft (whole days, rounded down; negative once expired) | null, state: unknown | ok | warn_30 | warn_14 | warn_7 | expired } */
export function expiryState(expiresAt, now = new Date()) {
  const t = expiresAt == null ? NaN : new Date(expiresAt).getTime();
  if (!Number.isFinite(t)) return { daysLeft: null, state: 'unknown' };
  const left = t - new Date(now).getTime();
  const daysLeft = Math.floor(left / DAY_MS);
  if (left <= 0) return { daysLeft, state: 'expired' };
  const state = daysLeft <= 7 ? 'warn_7' : daysLeft <= 14 ? 'warn_14' : daysLeft <= 30 ? 'warn_30' : 'ok';
  return { daysLeft, state };
}

export const EXPIRY_EXCEPTION_TYPE = 'testflight_expiry';
export const EXPIRY_KEY_PREFIX = 'testflight-expiry:';

/**
 * What the daily check should tell operations, or null for nothing.
 * Only when TestFlight is the channel in use and switched on. One alert per build and threshold (30, 14, 7 days, expired):
 * dedupeKey testflight-expiry:<build label, or the expiry instant when there is no label>:<threshold>.
 * With no expiry date recorded: one medium alert (testflight-expiry:<build label or "unlabelled">:missing).
 */
export function expiryAlert(config, now = new Date()) {
  if (!config || config.iosChannel !== 'testflight' || !config.iosAvailable) return null;
  const label = config.testflightBuildLabel || null;
  const { daysLeft, state } = expiryState(config.testflightBuildExpiresAt, now);
  if (state === 'unknown') {
    return {
      type: EXPIRY_EXCEPTION_TYPE, severity: 'medium', threshold: 'missing', dedupeKey: `${EXPIRY_KEY_PREFIX}${label || 'unlabelled'}:missing`,
      title: 'TestFlight is the iPhone install channel but no build expiry date is recorded',
      detail: { buildLabel: label, expiresAt: null, daysLeft: null, state },
    };
  }
  if (state === 'ok') return null;
  const expiresAt = new Date(config.testflightBuildExpiresAt).toISOString();
  const threshold = state === 'expired' ? 'expired' : state.slice('warn_'.length);
  const build = label ? `build ${label}` : 'build';
  return {
    type: EXPIRY_EXCEPTION_TYPE, severity: 'high', threshold, dedupeKey: `${EXPIRY_KEY_PREFIX}${label || expiresAt}:${threshold}`,
    title: state === 'expired'
      ? `TestFlight ${build} has expired: iPhone installs from the join link no longer work`
      : `TestFlight ${build} expires in ${daysLeft} day${daysLeft === 1 ? '' : 's'} (${expiresAt.slice(0, 10)}): upload a new build`,
    detail: { buildLabel: label, expiresAt, daysLeft, state },
  };
}

// ── Events from the /join page ────────────────────────────────────────────────────────────────────────────────────

/** THE list of events. A text column checked here, not in the database, so a new event needs no migration. */
export const ACQUISITION_EVENTS = Object.freeze([
  'page_view', 'platform_detected', 'platform_selected', 'android_click', 'ios_testflight_click', 'ios_app_store_click',
  'partner_click', 'lead_submitted',
]);
export const STORE_CLICK_EVENTS = Object.freeze(['android_click', 'ios_testflight_click', 'ios_app_store_click']);
export const PLATFORMS = Object.freeze(['android', 'ios', 'desktop', 'other']);
export const LANGS = Object.freeze(['en', 'sw']);
export const ATTRIBUTION_KEYS = Object.freeze(['source', 'medium', 'campaign', 'content', 'partner', 'ref']);
export const HEARD_VIA = Object.freeze([
  'instagram', 'facebook', 'whatsapp', 'tiktok', 'friend', 'gym', 'trainer', 'vendor', 'employer', 'hotel', 'event', 'website', 'other',
]);
export const SOURCE_METHODS = Object.freeze(['self_reported', 'link']);
/** How far the attribution in the report can be trusted: it is what clients said (see validateUserSource). */
export const ATTRIBUTION_TRUST = 'client_asserted';
/**
 * A campaign or partner row with fewer registered members than this does not say how many of them checked in or
 * paid: with one member behind a unique ref, that count would be that person's own payment status.
 */
export const SMALL_GROUP_MIN = 5;
export const EVENT_MAX_BYTES = 2000;
export const PAGE_MAX = 120;
export const EVENT_RATE_PER_MINUTE = 60;
/**
 * Accepted events a minute on ONE server, whatever address they come from, on top of the per-address limit: a flood
 * from many addresses still cannot fill the table faster than this. Past it events are dropped (the answer is 204).
 */
export const EVENT_GLOBAL_PER_MINUTE = 3000;
/**
 * How long an event row is kept. The daily job acquisition-event-purge deletes older rows while the gateway is on.
 * 400 days = a year-on-year comparison plus a month. A default: the owner may change it.
 */
export const EVENT_RETENTION_DAYS = 400;
const VISIT_ID = /^[A-Za-z0-9_-]{16,40}$/;
const ATTRIBUTION_VALUE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
// A link can be made by anyone, so a "campaign" may be someone's phone number or mailbox written to fit the charset.
// Digits only (separators aside), 9 to 15 of them, is the length of a phone number, national or international.
const PHONE_LIKE = /^\d{9,15}$/;
// name.gmail.com, name-yahoo.co.tz: a mailbox with the @ written as a separator.
const MAILBOX_LIKE = /(^|[._-])(gmail|googlemail|yahoo|ymail|hotmail|outlook|icloud|protonmail)\.(com|me|net|co\.[a-z]{2}|[a-z]{2})$/;
/** Does a value that fits the charset look like a phone number or a mailbox? Such a value is never stored. */
export const looksPersonal = s => PHONE_LIKE.test(String(s).replace(/[._-]/g, '')) || MAILBOX_LIKE.test(String(s).toLowerCase());

/**
 * A campaign-style value: trimmed, lower-cased, [a-z0-9][a-z0-9._-]{0,63}, and not something that looks like a phone
 * number or a mailbox (looksPersonal); anything else is null (never an error).
 */
export function cleanAttribution(v) {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s = String(v).trim().toLowerCase();
  return ATTRIBUTION_VALUE.test(s) && !looksPersonal(s) ? s : null;
}

/**
 * The /join page's own paths, as the website builds them (fitflex-website dist/join and dist/sw/join), with and
 * without the trailing slash. Nothing reads `page` in any report; it is kept so the two language pages can be told
 * apart in the raw rows, and it can hold nothing else.
 */
export const JOIN_PAGES = Object.freeze(['/join', '/join/', '/sw/join', '/sw/join/']);

/**
 * The page an event came from: one of JOIN_PAGES (query string and fragment removed), else '' — the stored value for
 * "not recorded" (the column is NOT NULL DEFAULT ''). Free text never gets in.
 */
export function cleanPage(v) {
  if (typeof v !== 'string' || v.length > PAGE_MAX * 4) return '';
  const path = v.trim().split(/[?#]/)[0];
  return JOIN_PAGES.includes(path) ? path : '';
}

/**
 * Checks { event, visitId, platform, lang, page, attribution } → the row to store (no id, time or day), or null to
 * ignore it quietly. An unknown event or a visit id of the wrong shape drops the event; an unknown platform is
 * counted as 'other', an unknown language as 'en', and a bad attribution value as null.
 */
export function validateAcquisitionEvent(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  if (typeof body.event !== 'string' || !ACQUISITION_EVENTS.includes(body.event)) return null;
  if (typeof body.visitId !== 'string' || !VISIT_ID.test(body.visitId)) return null;
  // A visit id is random (the page sends 32 hex characters). One made only of digits is a number someone chose.
  if (/^\d+$/.test(body.visitId.replace(/[_-]/g, ''))) return null;
  const a = body.attribution && typeof body.attribution === 'object' && !Array.isArray(body.attribution) ? body.attribution : {};
  const row = {
    event: body.event, visitId: body.visitId,
    platform: PLATFORMS.includes(body.platform) ? body.platform : 'other',
    lang: LANGS.includes(body.lang) ? body.lang : 'en',
    page: cleanPage(body.page),
  };
  for (const k of ATTRIBUTION_KEYS) row[k] = cleanAttribution(a[k]);
  return row;
}

/**
 * Checks what a signed-in person says about how they got here:
 * { method: self_reported | link, heardVia?, source?, medium?, campaign?, partner?, ref? }
 * → { value } or { error: 'invalid_method' | 'nothing_to_save', status: 400 }.
 *
 * CLIENT-ASSERTED, every field of it. `method: 'link'` and the campaign / partner / ref values are whatever the app
 * (or anyone holding a session) chose to send: nothing here proves the person followed that link or was referred by
 * that partner. They are for marketing counts only (ATTRIBUTION_TRUST). They must NEVER decide partner credit, a
 * referral reward, a commission or a payout; anything that pays needs its own server-verified record.
 */
export function validateUserSource(body) {
  if (!body || typeof body !== 'object' || !SOURCE_METHODS.includes(body.method)) return { error: 'invalid_method', status: 400 };
  const value = {
    method: body.method,
    heardVia: HEARD_VIA.includes(body.heardVia) ? body.heardVia : null,
    source: cleanAttribution(body.source), medium: cleanAttribution(body.medium), campaign: cleanAttribution(body.campaign),
    partner: cleanAttribution(body.partner), ref: cleanAttribution(body.ref),
  };
  if (!['heardVia', 'source', 'campaign', 'partner', 'ref'].some(k => value[k])) return { error: 'nothing_to_save', status: 400 };
  return { value };
}

// ── Who may send events ───────────────────────────────────────────────────────────────────────────────────────────

export const DEFAULT_ACQUISITION_ORIGINS = Object.freeze(['https://www.fitflex.africa', 'https://fitflex.africa']);
export function acquisitionOrigins(env = process.env) {
  const raw = String(env.ACQUISITION_ORIGINS ?? '').split(',').map(s => s.trim()).filter(Boolean);
  return raw.length ? raw : [...DEFAULT_ACQUISITION_ORIGINS];
}
/**
 * Browsers always send Origin on the /join page's cross-site POST, so an event is counted only from a listed origin
 * (same matching as the website counter, "https://*.example.dev" entries included). A request with NO Origin header
 * (curl, a local script) is counted only off production, so the page can be tried locally.
 */
export function eventOriginAllowed(origin, env = process.env) {
  if (origin === undefined || origin === null || origin === '') return env.NODE_ENV !== 'production';
  return originAllowed(origin, acquisitionOrigins(env));
}

// ── Report range ──────────────────────────────────────────────────────────────────────────────────────────────────

export const MAX_RANGE_DAYS = 92;
export const DEFAULT_RANGE_DAYS = 30;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** The East Africa Time calendar day of an instant (UTC+3, no daylight saving). */
export const eatDay = d => new Date(new Date(d).getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
const startOfEatDay = day => new Date(`${day}T00:00:00+03:00`);

/**
 * { from, to } as EAT calendar days (`to` inclusive), default the last 30, at most 92.
 * → { from, to, start, end, days } (start/end are instants, end exclusive) or { error: 'invalid_range', status: 400 }.
 */
export function reportRange({ from, to } = {}, now = new Date()) {
  const invalid = { error: 'invalid_range', status: 400, maxDays: MAX_RANGE_DAYS };
  const given = v => v !== undefined && v !== null && v !== '';
  if ((given(from) && typeof from !== 'string') || (given(to) && typeof to !== 'string')) return invalid;
  const real = d => DAY_RE.test(d) && !Number.isNaN(startOfEatDay(d).getTime()) && eatDay(startOfEatDay(d)) === d;
  const toDay = given(to) ? to : eatDay(now);
  if (!real(toDay)) return invalid;
  const fromDay = given(from) ? from : eatDay(new Date(startOfEatDay(toDay).getTime() - (DEFAULT_RANGE_DAYS - 1) * DAY_MS));
  if (!real(fromDay)) return invalid;
  const start = startOfEatDay(fromDay);
  const end = new Date(startOfEatDay(toDay).getTime() + DAY_MS);
  const days = Math.round((end - start) / DAY_MS);
  if (days < 1 || days > MAX_RANGE_DAYS) return invalid;
  return { from: fromDay, to: toDay, start, end, days };
}
