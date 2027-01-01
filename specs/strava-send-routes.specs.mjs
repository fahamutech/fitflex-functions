// "Send to Strava" through the real routes, guards and tables (STRAVA_SEND; docs/strava-send.md), on the CI database.
// Strava itself is made up: no request leaves this machine. Made-up members only, removed afterwards.
import { test, after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { users } from '../src/bootstrap/collections.mjs';
import { accountService, activityService } from '../src/bootstrap/services.mjs';
import { createStravaStore } from '../src/infra/strava-store-pg.mjs';
import { sign } from '../src/auth/jwt.mjs';
import { guardList } from '../src/shared/route-guard.mjs';
import { myRunOnStrava, myStrava, myStravaConnect, myStravaDisconnect, sendMyRunToStrava, stravaCallback } from '../functions/strava.mjs';

const SETTINGS = { STRAVA_SEND: 'true', STRAVA_CLIENT_ID: '12345', STRAVA_CLIENT_SECRET: 'made-up', STRAVA_REDIRECT_URL: 'https://api.example.test/strava/callback', STRAVA_TOKEN_KEY: randomBytes(32).toString('base64') };
const made = [];
const realFetch = globalThis.fetch;
let asked = [];
let answers = [];
before(() => {
  globalThis.fetch = async (url, options) => {
    asked.push({ url: String(url), body: options?.body });
    const [status, json] = answers.shift() ?? [500, {}];
    return { status, json: async () => json };
  };
});
beforeEach(() => { Object.assign(process.env, SETTINGS); asked = []; answers = []; });
after(async () => {
  globalThis.fetch = realFetch;
  for (const k of Object.keys(SETTINGS)) delete process.env[k];
  for (const id of made) await users.removeAsync(u => u.id === id);
  await db('User').whereIn('id', made).del();
  await db.destroy();
});

const res = () => ({ statusCode: 200, body: null, headers: {}, status(c) { this.statusCode = c; return this; }, set(h) { Object.assign(this.headers, h); return this; }, setHeader() {}, json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; } });
async function call(route, as, { params = {}, body = {}, query = {} } = {}) {
  const req = { method: route.method.toUpperCase(), headers: as ? { authorization: `Bearer ${sign(as)}` } : {}, params, body, query };
  const out = res();
  for (const g of guardList(route.onGuard)) { let ok = false; await g(req, out, () => { ok = true; }); if (!ok) return out; }
  await route.onRequest(req, out);
  return out;
}
async function member() {
  const sub = `mem_strava_${randomUUID().slice(0, 8)}`; made.push(sub);
  const at = new Date().toISOString();
  await users.insertAsync({ id: sub, userType: 'member', displayName: 'Strava Spec', accountStatus: 'active', createdAt: at, updatedAt: at });
  return { sub, userType: 'member' };
}
/** A 1 km run that ended ten minutes ago, saved the way the app saves one. */
async function run(as) {
  const t0 = Date.now() - 15 * 60_000;
  const segments = [Array.from({ length: 11 }, (_, i) => [-6.8 + i * 0.0009, 39.28, 20, t0 + i * 30_000, 5])];
  const out = await activityService.recordRun(as.sub, { type: 'running', segments, notes: 'Coco Beach' });
  assert.ok(out.activity, JSON.stringify(out));
  return out.activity.id;
}
const expires = () => Math.floor(Date.now() / 1000) + 6 * 3600;
const TOKENS = () => [200, { access_token: 'made-up-access', refresh_token: 'made-up-refresh', expires_at: expires() }];
async function connect(as) {
  const { body } = await call(myStravaConnect, as);
  const state = new URL(body.url).searchParams.get('state');
  answers = [TOKENS()];
  return call(stravaCallback, null, { query: { state, code: 'c1', scope: 'read,activity:write' } });
}
const ALL = [myStrava, myStravaConnect, myStravaDisconnect, myRunOnStrava, sendMyRunToStrava, stravaCallback];

test('STR-01 off, or a setting missing: the routes do not exist. On: members only', async () => {
  const as = await member();
  for (const change of [{ STRAVA_SEND: 'false' }, { STRAVA_CLIENT_SECRET: '' }, { STRAVA_TOKEN_KEY: 'short' }]) {
    Object.assign(process.env, SETTINGS, change);
    for (const r of ALL) assert.deepEqual([(await call(r, as, { params: { id: 'x' } })).statusCode], [404], r.path);
  }
  Object.assign(process.env, SETTINGS);
  for (const r of ALL.slice(0, 5)) {
    assert.equal((await call(r, null, { params: { id: 'x' } })).statusCode, 401, r.path);
    assert.equal((await call(r, { sub: 'own_1', userType: 'gym_operator' }, { params: { id: 'x' } })).statusCode, 403, r.path);
  }
  assert.equal(asked.length, 0);
});

test('STR-02 connect, send a run once, disconnect', async () => {
  const as = await member(); const id = await run(as);
  assert.deepEqual((await call(myStrava, as)).body, { connected: false });
  assert.deepEqual((await call(sendMyRunToStrava, as, { params: { id } })).body, { error: 'strava_reconnect' });
  const back = await connect(as);
  assert.equal(back.statusCode, 200);
  assert.match(back.body, /Strava is connected/);
  assert.equal(back.headers['Cache-Control'], 'no-store');
  assert.deepEqual((await call(myStrava, as)).body, { connected: true });
  const row = await db('StravaConnection').where({ userId: as.sub }).first();
  assert.ok(!JSON.stringify(row).includes('made-up'), 'tokens are sealed in the table');
  assert.deepEqual((await call(myRunOnStrava, as, { params: { id } })).body, { connected: true, state: 'none' });

  asked = []; answers = [[201, { id_str: '900' }], [200, { error: null, activity_id: 777 }]];
  assert.deepEqual((await call(sendMyRunToStrava, as, { params: { id } })).body, { state: 'sent', url: 'https://www.strava.com/activities/777' });
  assert.equal(asked[0].body.get('name'), 'Coco Beach');
  assert.deepEqual((await call(sendMyRunToStrava, as, { params: { id } })).body, { state: 'sent' });
  assert.equal(asked.length, 2, 'sent once');
  assert.deepEqual((await call(myRunOnStrava, as, { params: { id } })).body, { connected: true, state: 'sent' });
  const other = await member();
  assert.equal((await call(myRunOnStrava, other, { params: { id } })).statusCode, 404);

  asked = []; answers = [[200, null]];
  assert.deepEqual((await call(myStravaDisconnect, as)).body, { connected: false });
  assert.match(asked[0].url, /oauth\/revoke$/);
  assert.equal(await db('StravaConnection').where({ userId: as.sub }).first(), undefined);
});

test('STR-03 the page after Strava: fixed sentences, nothing from the address, a session is not a state', async () => {
  const as = await member();
  for (const query of [{}, { state: '<script>x</script>', code: '<script>y</script>' }, { state: sign(as), code: 'c', scope: 'activity:write' }]) {
    const out = await call(stravaCallback, null, { query });
    assert.equal(out.statusCode, 400);
    assert.match(out.body, /This link has expired/);
    assert.ok(!out.body.includes('<script>'));
  }
  assert.equal(asked.length, 0);
  assert.deepEqual((await call(myStrava, as)).body, { connected: false });
});

test('STR-04 two taps together send one; a tap that died frees itself after two minutes', async () => {
  const as = await member(); const id = await run(as); const store = createStravaStore({ db }); const at = new Date();
  const taps = await Promise.all([1, 2, 3].map(() => store.claim({ activityId: id, userId: as.sub, at })));
  assert.deepEqual(taps.filter(Boolean).length, 1);
  assert.equal(await store.claim({ activityId: id, userId: as.sub, at: new Date(+at + 60_000) }), false);
  assert.equal(await store.claim({ activityId: id, userId: as.sub, at: new Date(+at + 180_000) }), true);
  await store.updateSend(id, { uploadId: '900' });
  assert.equal(await store.claim({ activityId: id, userId: as.sub, at: new Date(+at + 900_000) }), false, 'Strava has it');
});

test('STR-05 a deleted run takes its record along; a deleted account tells Strava and leaves nothing', async () => {
  const as = await member(); const [a, b] = [await run(as), await run(as)];
  await connect(as);
  for (const id of [a, b]) { answers = [[201, { id_str: '900' }], [200, { activity_id: 777 }]]; await call(sendMyRunToStrava, as, { params: { id } }); }
  assert.equal((await activityService.remove(as.sub, a)).deleted, true);
  assert.deepEqual((await db('StravaSend').where({ userId: as.sub })).map(r => r.activityId), [b]);
  asked = []; answers = [[200, null]];
  const gone = await accountService.deleteMyAccount({ id: as.sub, userType: 'member' });
  assert.equal(gone.ok, true, JSON.stringify(gone));
  assert.match(asked[0].url, /oauth\/revoke$/);
  for (const t of ['StravaConnection', 'StravaSend']) assert.equal((await db(t).where({ userId: as.sub })).length, 0, t);
});
