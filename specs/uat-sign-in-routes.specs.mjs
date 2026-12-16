// functions/uat-sign-in.mjs: both routes answer 404 unless the backend runs as UAT, and never let a browser cache or
// pass on what they return. The service behind them is covered in uat-sign-in.specs.mjs.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { uatSignInRedeem, uatSignOut } from '../functions/uat-sign-in.mjs';
import { db } from '../src/infra/knex-store.mjs';

const res = () => ({
  statusCode: 200, body: null, headers: {},
  status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; }, set(h) { Object.assign(this.headers, h); return this; },
});
const saved = { FITFLEX_ENV: process.env.FITFLEX_ENV, NODE_ENV: process.env.NODE_ENV };
after(async () => { Object.assign(process.env, saved); if (saved.FITFLEX_ENV === undefined) delete process.env.FITFLEX_ENV; await db.destroy(); });

test('outside UAT both routes answer 404, with no-store headers', async () => {
  delete process.env.FITFLEX_ENV;
  for (const route of [uatSignInRedeem, uatSignOut]) {
    const r = res();
    await route.onRequest({ body: { code: 'A'.repeat(43) }, user: { sub: 'uat_gd_rep' }, headers: {}, ip: '127.0.0.1' }, r);
    assert.equal(r.statusCode, 404, route.path);
    assert.equal(r.headers['Cache-Control'], 'no-store');
    assert.equal(r.headers['Referrer-Policy'], 'no-referrer');
  }
  process.env.FITFLEX_ENV = 'uat'; process.env.NODE_ENV = 'production';
  const r = res();
  await uatSignInRedeem.onRequest({ body: { code: 'A'.repeat(43) }, headers: {}, ip: '127.0.0.1' }, r);
  assert.equal(r.statusCode, 404, 'never with NODE_ENV=production');
});

test('in UAT an unknown code is refused, and sign-out needs a signed-in person (guarded route)', async () => {
  process.env.FITFLEX_ENV = 'uat'; process.env.NODE_ENV = 'development';
  const r = res();
  await uatSignInRedeem.onRequest({ body: { code: 'B'.repeat(43) }, headers: {}, ip: '127.0.0.1' }, r);
  assert.equal(r.statusCode, 401);
  assert.deepEqual(r.body, { error: 'link_used_expired_or_replaced' });
  assert.equal(typeof uatSignOut.onGuard, 'function');
  assert.equal(uatSignInRedeem.onGuard, undefined, 'redeeming needs no session: the code is the proof');
});
