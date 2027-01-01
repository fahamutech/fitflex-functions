// A member sends their own recorded runs to their own Strava (STRAVA_SEND, off by default; docs/strava-send.md).
//
// One way only. FitFlex asks Strava for permission to upload and for nothing else, so it cannot read anyone's Strava
// activities, and it keeps nothing that comes from Strava except the two tokens. A run goes only when the member taps.
// Never logged: a token, a code, a place, a run's name.
import { openToken, runToGpx, sealToken } from '../shared/strava.mjs';

const OAUTH = 'https://www.strava.com/oauth';
// Strava moves this to https://www.api-v3.strava.com on June 1, 2027.
const API = 'https://www.strava.com/api/v3';
const SCOPE = 'activity:write';
const TIMEOUT_MS = 10_000;
const UPLOAD_TIMEOUT_MS = 20_000;
const REFRESH_BEFORE_MS = 10 * 60 * 1000;
const CHECKS = 4;
const ACTIVITY_URL = id => `https://www.strava.com/activities/${id}`;
const fail = (error, status) => ({ error, status });
const RECONNECT = fail('strava_reconnect', 409);

/**
 * @param {{ store: object, activities: object, routes: object, config: () => object | null,
 *   signState: (userId: string) => string, readState: (state: unknown) => string | null,
 *   fetchImpl?: typeof fetch, now?: () => Date, sleep?: (ms: number) => Promise<void> }} deps
 */
export function createStravaService({
  store, activities, routes, config, signState, readState,
  fetchImpl = (...a) => globalThis.fetch(...a), now = () => new Date(), sleep = ms => new Promise((r) => { setTimeout(r, ms); }),
}) {
  /** One request to Strava: { status, json }; status 0 when it could not be reached. Never throws. */
  async function ask(url, options = {}, timeoutMs = TIMEOUT_MS) {
    try {
      const res = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs), ...options });
      let json = null;
      try { json = await res.json(); } catch { json = null; }
      return { status: res.status, json };
    } catch { return { status: 0, json: null }; }
  }
  const token = fields => ask(`${OAUTH}/token`, {
    method: 'POST', body: new URLSearchParams({ client_id: config().clientId, client_secret: config().clientSecret, ...fields }),
  });
  const usable = j => Boolean(j && typeof j.access_token === 'string' && j.access_token && typeof j.refresh_token === 'string' && j.refresh_token && Number.isFinite(j.expires_at));
  const sealed = (userId, j) => ({
    accessToken: sealToken(j.access_token, config().tokenKey, userId),
    refreshToken: sealToken(j.refresh_token, config().tokenKey, userId),
    expiresAt: new Date(j.expires_at * 1000),
  });

  async function revoke(userId, row) {
    const c = config();
    const refreshToken = c && row ? openToken(row.refreshToken, c.tokenKey, userId) : null;
    if (!refreshToken) return;
    await ask(`${OAUTH}/revoke`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString('base64')}` },
      body: new URLSearchParams({ token: refreshToken, token_type_hint: 'refresh_token' }),
    }, 5_000);
  }

  /** A working access token: { accessToken } or { error }. A member who removed FitFlex in Strava is disconnected here. */
  async function accessFor(userId) {
    const out = await store.withConnection(userId, async (row, save) => {
      if (!row) return RECONNECT;
      const key = config().tokenKey;
      const accessToken = openToken(row.accessToken, key, userId);
      if (accessToken && +new Date(row.expiresAt) - +now() > REFRESH_BEFORE_MS) return { accessToken };
      const refreshToken = openToken(row.refreshToken, key, userId);
      if (!refreshToken) return { ...RECONNECT, drop: true };
      const r = await token({ grant_type: 'refresh_token', refresh_token: refreshToken });
      // Only when Strava refuses this member's token; a wrong setting of ours must not disconnect anybody.
      if ((r.status === 400 || r.status === 401) && /refresh/i.test(JSON.stringify(r.json?.errors ?? ''))) return { ...RECONNECT, drop: true };
      if (r.status !== 200 || !usable(r.json)) return fail('strava_unavailable', 503);
      await save({ ...sealed(userId, r.json), updatedAt: now() });
      return { accessToken: r.json.access_token };
    });
    if (!out.drop) return out;
    await store.dropConnection(userId);
    return RECONNECT;
  }

  /** What Strava says no with, in the app's words. */
  async function refused(userId, status) {
    if (status === 401) { await store.dropConnection(userId); return RECONNECT; }
    if (status === 400 || status === 422) return fail('strava_rejected', 422);
    if (status === 429) return fail('strava_busy', 503);
    return fail('strava_unavailable', 503);
  }

  async function ownRun(userId, activityId) {
    const a = await activities.findByIdAsync(activityId);
    if (!a || a.userId !== userId) return fail('not_found', 404);
    // Only what FitFlex recorded itself: never a watch's run, which may have come from Strava in the first place.
    if (a.source !== 'fitflex' || a.type !== 'running' || !a.hasRoute) return fail('not_a_recorded_run', 409);
    return { activity: a };
  }

  /** Whether Strava has finished reading the file: { state, url? } or { error }. */
  async function look({ userId, activityId, uploadId, accessToken }) {
    const r = await ask(`${API}/uploads/${encodeURIComponent(uploadId)}`, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (r.status !== 200) return r.status === 401 ? refused(userId, 401) : { state: 'processing' };
    const sent = async (id) => {
      await store.updateSend(activityId, { status: 'sent', uploadId: null, sentAt: now() });
      return { state: 'sent', ...(/^\d+$/.test(String(id ?? '')) ? { url: ACTIVITY_URL(id) } : {}) };
    };
    if (r.json?.activity_id) return sent(r.json.activity_id);
    if (!r.json?.error) return { state: 'processing' };
    // Already there, for example recorded by Strava itself: as good as sent.
    const same = /duplicate of\D{0,60}?(\d+)/i.exec(String(r.json.error));
    if (same || /duplicate/i.test(String(r.json.error))) return sent(same?.[1]);
    await store.dropSend(activityId);
    return fail('strava_rejected', 422);
  }

  return {
    async status(userId) {
      return { connected: Boolean(await store.connection(userId)) };
    },

    /** The Strava page that asks the member. `web`: from a browser, where Strava's own app cannot open. */
    connect(userId, { web = false } = {}) {
      const query = new URLSearchParams({
        client_id: config().clientId, redirect_uri: config().redirectUrl, response_type: 'code', approval_prompt: 'auto', scope: SCOPE, state: signState(userId),
      });
      return { url: `${OAUTH}/${web ? '' : 'mobile/'}authorize?${query}` };
    },

    /** Strava sends the member's browser back here: { ok } or { error: declined | expired | no_upload | full | failed }. */
    async finish({ state, code, scope, error } = {}) {
      const userId = readState(state);
      if (!userId) return { error: 'expired' };
      if (error || typeof code !== 'string' || !code) return { error: 'declined' };
      if (!String(scope ?? '').split(/[\s,]+/).includes(SCOPE)) return { error: 'no_upload' };
      const r = await token({ grant_type: 'authorization_code', code });
      // 403: as many people are connected as Strava allows this app.
      if (r.status === 403) return { error: 'full' };
      if (r.status !== 200 || !usable(r.json)) return { error: 'failed' };
      await store.saveConnection({ userId, ...sealed(userId, r.json), at: now() });
      return { ok: true };
    },

    async disconnect(userId) {
      const row = await store.connection(userId);
      await store.dropConnection(userId);
      await revoke(userId, row);
      return { connected: false };
    },

    /**
     * Account deletion: the row goes with the account, so it is read first. Returns what to call once the account is gone,
     * which tells Strava that the permission has ended. Neither half ever stops a deletion.
     */
    async beforeDeletion(userId) {
      let row = null;
      try { row = await store.connection(userId); } catch (err) { console.warn('[strava] connection not read before account deletion:', err?.code ?? err?.name); }
      return () => revoke(userId, row);
    },

    /** One run: { connected, state: none | processing | sent, url? }. url only when Strava has just said so. */
    async runStatus(userId, activityId) {
      const own = await ownRun(userId, activityId);
      if (own.error) return own;
      const connected = Boolean(await store.connection(userId));
      const row = await store.send(activityId);
      if (!row) return { connected, state: 'none' };
      if (row.status === 'sent' || !row.uploadId || !connected) return { connected, state: row.status };
      const access = await accessFor(userId);
      if (access.error) return { connected: access.error !== 'strava_reconnect', state: 'processing' };
      const seen = await look({ userId, activityId, uploadId: row.uploadId, accessToken: access.accessToken });
      return seen.error ? { connected: seen.error !== 'strava_reconnect', state: seen.error === 'strava_rejected' ? 'none' : 'processing' } : { connected, ...seen };
    },

    /** Send one run, once. A second tap answers what the first one came to. */
    async sendRun(userId, activityId) {
      const own = await ownRun(userId, activityId);
      if (own.error) return own;
      const route = await routes.findByIdAsync(activityId);
      if (!route || route.userId !== userId || !route.segments?.some(s => s.length > 1)) return fail('not_a_recorded_run', 409);
      const access = await accessFor(userId);
      if (access.error) return access;
      if (!await store.claim({ activityId, userId, at: now() })) {
        const row = await store.send(activityId);
        if (row?.status !== 'processing' || !row.uploadId) return { state: row?.status ?? 'processing' };
        return look({ userId, activityId, uploadId: row.uploadId, accessToken: access.accessToken });
      }
      const name = String(own.activity.notes ?? '').trim().slice(0, 100);
      const form = new FormData();
      form.set('data_type', 'gpx');
      form.set('sport_type', 'Run');
      form.set('external_id', `fitflex-${activityId}`);
      if (name) form.set('name', name);
      form.set('file', new Blob([runToGpx({ segments: route.segments, name })], { type: 'application/gpx+xml' }), `fitflex-${activityId}.gpx`);
      const up = await ask(`${API}/uploads`, { method: 'POST', headers: { Authorization: `Bearer ${access.accessToken}` }, body: form }, UPLOAD_TIMEOUT_MS);
      const uploadId = up.status === 201 || up.status === 200 ? String(up.json?.id_str ?? up.json?.id ?? '') : '';
      if (!/^\d+$/.test(uploadId)) {
        await store.dropSend(activityId);
        return refused(userId, up.status);
      }
      await store.updateSend(activityId, { uploadId });
      // Strava usually needs about two seconds to read the file.
      for (let i = 0; i < CHECKS; i++) {
        await sleep(1_000);
        const seen = await look({ userId, activityId, uploadId, accessToken: access.accessToken });
        if (seen.error || seen.state === 'sent') return seen;
      }
      return { state: 'processing' };
    },
  };
}
