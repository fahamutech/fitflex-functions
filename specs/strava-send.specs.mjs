// Sending a recorded run to Strava (STRAVA_SEND; docs/strava-send.md): the file, the sealed tokens and the conversation
// with Strava. No network and no database: Strava and the store are made up here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openToken, runToGpx, sealToken, stravaConfig } from '../src/shared/strava.mjs';
import { createStravaService } from '../src/services/strava-service.mjs';

const ENV = { STRAVA_CLIENT_ID: '12345', STRAVA_CLIENT_SECRET: 'made-up', STRAVA_REDIRECT_URL: 'https://api.example.test/strava/callback', STRAVA_TOKEN_KEY: randomBytes(32).toString('base64') };
const CONFIG = stravaConfig(ENV);
const NOW = new Date('2027-01-02T08:00:00.000Z');
const T0 = Date.parse('2027-01-02T05:00:00.000Z');
const HOUR = 3_600;
const secs = d => Math.floor(+d / 1000);
const SEGMENTS = [[[-6.8, 39.28, 20, T0, 5], [-6.799, 39.28, null, T0 + 30_000, 5]], [[-6.798, 39.28, 21.5, T0 + 90_000, 5], [-6.797, 39.28, 21, T0 + 120_000, 5]]];

function setup({ answers = [], connected = true, expiresIn = 5 * HOUR, activity = {}, route = {} } = {}) {
  const calls = [];
  const rows = { connection: null, send: null };
  const row = (access, refresh, seconds) => ({ userId: 'u1', accessToken: sealToken(access, CONFIG.tokenKey, 'u1'), refreshToken: sealToken(refresh, CONFIG.tokenKey, 'u1'), expiresAt: new Date(+NOW + seconds * 1000) });
  if (connected) rows.connection = row('access-1', 'refresh-1', expiresIn);
  const store = {
    connection: async () => rows.connection,
    saveConnection: async (r) => { rows.connection = r; },
    dropConnection: async () => { rows.connection = null; },
    withConnection: async (_id, fn) => fn(rows.connection, async (patch) => { rows.connection = { ...rows.connection, ...patch }; }),
    send: async () => rows.send,
    claim: async (r) => { if (rows.send) return false; rows.send = { ...r, status: 'processing', uploadId: null }; return true; },
    updateSend: async (_id, patch) => { rows.send = { ...rows.send, ...patch }; },
    dropSend: async () => { rows.send = null; },
  };
  const run = { id: 'act_1', userId: 'u1', type: 'running', source: 'fitflex', hasRoute: true, notes: 'Coco Beach & back', ...activity };
  const svc = createStravaService({
    store, config: () => CONFIG, now: () => NOW, sleep: async () => {},
    activities: { findByIdAsync: async id => (id === run.id ? run : null) },
    routes: { findByIdAsync: async id => (id === run.id ? { id, userId: 'u1', segments: SEGMENTS, ...route } : null) },
    signState: id => `signed.${id}`, readState: s => (String(s).startsWith('signed.') ? s.slice(7) : null),
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), method: options.method ?? 'GET', headers: options.headers ?? {}, body: options.body });
      const a = answers.shift();
      assert.ok(a, `unexpected request: ${url}`);
      if (a instanceof Error) throw a;
      return { status: a[0], json: async () => a[1] };
    },
  });
  return { svc, calls, rows, answers };
}
const UPLOADED = [201, { id_str: '900', id: 900, error: null, activity_id: null }];
const READY = [200, { id_str: '900', error: null, activity_id: 777 }];
const tokens = (n, seconds = 6 * HOUR) => [200, { access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_at: secs(NOW) + seconds }];

test('the settings: all four or nothing', () => {
  assert.equal(CONFIG.clientId, '12345');
  for (const k of Object.keys(ENV)) assert.equal(stravaConfig({ ...ENV, [k]: '' }), null, k);
  assert.equal(stravaConfig({ ...ENV, STRAVA_TOKEN_KEY: 'short' }), null);
  assert.equal(stravaConfig({ ...ENV, STRAVA_REDIRECT_URL: 'http://api.example.test/strava/callback' }), null);
});

test('a token is sealed for one member and one key', () => {
  const s = sealToken('secret-token', CONFIG.tokenKey, 'u1');
  assert.ok(!s.includes('secret-token'));
  assert.equal(openToken(s, CONFIG.tokenKey, 'u1'), 'secret-token');
  assert.equal(openToken(s, CONFIG.tokenKey, 'u2'), null);
  assert.equal(openToken(s, randomBytes(32), 'u1'), null);
  assert.equal(openToken('nonsense', CONFIG.tokenKey, 'u1'), null);
});

test('the run as GPX: pauses stay pauses, every point has its time, a name cannot break the file', () => {
  const gpx = runToGpx({ segments: SEGMENTS, name: 'A <b> & "c"\u0000' });
  assert.equal(gpx.match(/<trkseg>/g).length, 2);
  assert.equal(gpx.match(/<trkpt /g).length, 4);
  assert.equal(gpx.match(/<time>/g).length, 4);
  assert.equal(gpx.match(/<ele>/g).length, 3, 'no height is made up');
  assert.ok(gpx.includes('<name>A &lt;b&gt; &amp; &quot;c&quot;</name>'));
  assert.ok(gpx.includes('<trkpt lat="-6.8" lon="39.28"><ele>20</ele><time>2027-01-02T05:00:00.000Z</time></trkpt>'));
});

test('connect asks Strava for permission to upload and nothing else', () => {
  const { svc } = setup();
  const url = new URL(svc.connect('u1').url);
  assert.equal(url.origin + url.pathname, 'https://www.strava.com/oauth/mobile/authorize');
  assert.equal(url.searchParams.get('scope'), 'activity:write');
  assert.equal(url.searchParams.get('redirect_uri'), ENV.STRAVA_REDIRECT_URL);
  assert.ok(!svc.connect('u1').url.includes('made-up'), 'the secret stays here');
  assert.equal(new URL(svc.connect('u1', { web: true }).url).pathname, '/oauth/authorize');
});

test('coming back from Strava: connected only with a good state, a code and the upload permission', async () => {
  const good = { state: 'signed.u1', code: 'c1', scope: 'read,activity:write' };
  const a = setup({ connected: false, answers: [tokens(1)] });
  assert.deepEqual(await a.svc.finish(good), { ok: true });
  assert.equal(openToken(a.rows.connection.refreshToken, CONFIG.tokenKey, 'u1'), 'refresh-1');
  assert.ok(!JSON.stringify(a.rows.connection).includes('access-1'));
  for (const [change, error] of [[{ state: 'forged' }, 'expired'], [{ error: 'access_denied', code: undefined }, 'declined'], [{ scope: 'read' }, 'no_upload']]) {
    const s = setup({ connected: false });
    assert.deepEqual(await s.svc.finish({ ...good, ...change }), { error });
    assert.equal(s.rows.connection, null);
    assert.equal(s.calls.length, 0);
  }
  assert.deepEqual(await setup({ connected: false, answers: [[403, {}]] }).svc.finish(good), { error: 'full' });
  assert.deepEqual(await setup({ connected: false, answers: [new Error('down')] }).svc.finish(good), { error: 'failed' });
});

test('a run is sent with its route and name, once', async () => {
  const { svc, calls, rows } = setup({ answers: [UPLOADED, [200, { id_str: '900', error: null, activity_id: null }], READY] });
  assert.deepEqual(await svc.sendRun('u1', 'act_1'), { state: 'sent', url: 'https://www.strava.com/activities/777' });
  const up = calls[0];
  assert.equal(up.url, 'https://www.strava.com/api/v3/uploads');
  assert.equal(up.headers.Authorization, 'Bearer access-1');
  assert.deepEqual([up.body.get('data_type'), up.body.get('sport_type'), up.body.get('external_id'), up.body.get('name')], ['gpx', 'Run', 'fitflex-act_1', 'Coco Beach & back']);
  assert.ok((await up.body.get('file').text()).includes('Coco Beach &amp; back'));
  assert.equal(rows.send.status, 'sent');
  assert.equal(rows.send.uploadId, null);
  assert.ok(!JSON.stringify(rows.send).includes('777'), 'nothing of Strava\'s is kept');
  assert.deepEqual(await svc.sendRun('u1', 'act_1'), { state: 'sent' });
  assert.equal(calls.length, 3, 'not sent again');
  assert.deepEqual(await svc.runStatus('u1', 'act_1'), { connected: true, state: 'sent' });
});

test('slow to read: processing, and asking later finds it there', async () => {
  const wait = [200, { id_str: '900', error: null, activity_id: null }];
  const s = setup({ answers: [UPLOADED, wait, wait, wait, wait] });
  assert.deepEqual(await s.svc.sendRun('u1', 'act_1'), { state: 'processing' });
  s.answers.push(READY);
  assert.deepEqual(await s.svc.runStatus('u1', 'act_1'), { connected: true, state: 'sent', url: 'https://www.strava.com/activities/777' });
});

test('already on Strava counts as sent; a file Strava cannot use can be tried again', async () => {
  const dup = setup({ answers: [UPLOADED, [200, { error: "fitflex-act_1.gpx duplicate of <a href='/activities/555'>Morning Run</a>", activity_id: null }]] });
  assert.deepEqual(await dup.svc.sendRun('u1', 'act_1'), { state: 'sent', url: 'https://www.strava.com/activities/555' });
  const bad = setup({ answers: [UPLOADED, [200, { error: 'The file is malformed.', activity_id: null }]] });
  assert.deepEqual(await bad.svc.sendRun('u1', 'act_1'), { error: 'strava_rejected', status: 422 });
  assert.equal(bad.rows.send, null);
});

test('only the member\'s own runs that FitFlex recorded', async () => {
  const s = setup();
  assert.equal((await s.svc.sendRun('u2', 'act_1')).error, 'not_found');
  assert.equal((await s.svc.runStatus('u2', 'act_1')).error, 'not_found');
  assert.equal((await s.svc.sendRun('u1', 'act_2')).error, 'not_found');
  for (const activity of [{ source: 'device' }, { source: 'manual' }, { type: 'walking' }, { hasRoute: false }]) {
    assert.equal((await setup({ activity }).svc.sendRun('u1', 'act_1')).error, 'not_a_recorded_run');
  }
  assert.equal((await setup({ route: { segments: [] } }).svc.sendRun('u1', 'act_1')).error, 'not_a_recorded_run');
  assert.equal(s.calls.length, 0);
});

test('an old access token is renewed first, and the newest refresh token is the one kept', async () => {
  const s = setup({ expiresIn: 60, answers: [tokens(2), UPLOADED, READY] });
  assert.equal((await s.svc.sendRun('u1', 'act_1')).state, 'sent');
  assert.equal(s.calls[0].body.get('refresh_token'), 'refresh-1');
  assert.equal(s.calls[1].headers.Authorization, 'Bearer access-2');
  assert.equal(openToken(s.rows.connection.refreshToken, CONFIG.tokenKey, 'u1'), 'refresh-2');
});

test('permission ended in Strava: connect again. A wrong setting of ours disconnects nobody', async () => {
  const ended = setup({ answers: [[401, {}]] });
  assert.deepEqual(await ended.svc.sendRun('u1', 'act_1'), { error: 'strava_reconnect', status: 409 });
  assert.equal(ended.rows.connection, null);
  assert.equal(ended.rows.send, null);
  const old = setup({ expiresIn: 0, answers: [[400, { errors: [{ resource: 'RefreshToken', field: 'refresh_token', code: 'invalid' }] }]] });
  assert.equal((await old.svc.sendRun('u1', 'act_1')).error, 'strava_reconnect');
  assert.equal(old.rows.connection, null);
  const ours = setup({ expiresIn: 0, answers: [[401, { errors: [{ resource: 'Application', field: 'client_secret', code: 'invalid' }] }]] });
  assert.equal((await ours.svc.sendRun('u1', 'act_1')).error, 'strava_unavailable');
  assert.ok(ours.rows.connection);
});

test('Strava busy or down: nothing is marked as sent, so the member can try again', async () => {
  for (const [answer, error] of [[[429, {}], 'strava_busy'], [[500, {}], 'strava_unavailable'], [new Error('down'), 'strava_unavailable'], [[400, {}], 'strava_rejected']]) {
    const s = setup({ answers: [answer] });
    assert.equal((await s.svc.sendRun('u1', 'act_1')).error, error);
    assert.equal(s.rows.send, null);
    assert.ok(s.rows.connection);
  }
});

test('disconnect: the tokens go at once, and Strava is told', async () => {
  const s = setup({ answers: [[200, null]] });
  assert.deepEqual(await s.svc.disconnect('u1'), { connected: false });
  assert.equal(s.rows.connection, null);
  assert.equal(s.calls[0].url, 'https://www.strava.com/oauth/revoke');
  assert.equal(s.calls[0].body.get('token'), 'refresh-1');
  const down = setup({ answers: [new Error('down')] });
  await down.svc.disconnect('u1');
  assert.equal(down.rows.connection, null);
});

test('account deletion: Strava is told only once the account is gone, and nothing here can stop it', async () => {
  const s = setup({ answers: [new Error('down')] });
  const end = await s.svc.beforeDeletion('u1');
  assert.equal(s.calls.length, 0);
  s.rows.connection = null;
  await end();
  assert.equal(s.calls[0].body.get('token'), 'refresh-1');
  const none = setup({ connected: false });
  await (await none.svc.beforeDeletion('u1'))();
  assert.equal(none.calls.length, 0);
});
