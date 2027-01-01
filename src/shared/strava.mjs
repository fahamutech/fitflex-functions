// Sending a run to Strava (STRAVA_SEND; docs/strava-send.md): the settings, the run as a GPX file, and the seal on a
// member's Strava tokens. Pure: no network, no database.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** The Strava settings, or null while any is missing or wrong: the feature is then off, whatever the switch says. */
export function stravaConfig(env = process.env) {
  const text = name => String(env?.[name] ?? '').trim();
  const clientId = text('STRAVA_CLIENT_ID');
  const clientSecret = text('STRAVA_CLIENT_SECRET');
  const redirectUrl = text('STRAVA_REDIRECT_URL');
  const tokenKey = Buffer.from(text('STRAVA_TOKEN_KEY'), 'base64');
  if (!/^\d+$/.test(clientId) || !clientSecret || !/^https:\/\/\S+\/strava\/callback$/.test(redirectUrl) || tokenKey.length !== 32) return null;
  return { clientId, clientSecret, redirectUrl, tokenKey };
}

/** Seal a token for the database. Bound to the member, so a row copied onto someone else does not open. */
export function sealToken(token, key, userId) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(String(userId)));
  const body = Buffer.concat([c.update(String(token), 'utf8'), c.final()]);
  return ['v1', iv, c.getAuthTag(), body].map(p => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
}

/** The token, or null when it was sealed with another key, for another member, or changed. */
export function openToken(sealed, key, userId) {
  const [version, iv, tag, body] = String(sealed ?? '').split('.');
  if (version !== 'v1' || !iv || !tag || !body) return null;
  try {
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    d.setAAD(Buffer.from(String(userId)));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
  } catch { return null; }
}

const xml = s => String(s)
  // Characters XML 1.0 cannot hold at all.
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * A recorded run as GPX 1.1: one <trkseg> per stretch between pauses, every point with its time.
 * `segments` is what ActivityRoute holds: [[[lat, lng, altitudeM | null, timeMs, accuracyM | null], …], …].
 */
export function runToGpx({ segments, name = null }) {
  const point = ([lat, lng, alt, t]) =>
    `<trkpt lat="${Number(lat)}" lon="${Number(lng)}">${alt == null ? '' : `<ele>${Number(alt)}</ele>`}<time>${new Date(t).toISOString()}</time></trkpt>`;
  const body = segments.filter(s => s.length).map(s => `<trkseg>${s.map(point).join('')}</trkseg>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="FitFlex" xmlns="http://www.topografix.com/GPX/1/1"><trk>${name ? `<name>${xml(name)}</name>` : ''}<type>running</type>${body}</trk></gpx>\n`;
}
