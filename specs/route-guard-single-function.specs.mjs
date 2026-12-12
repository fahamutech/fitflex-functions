// Every route's onGuard is ONE function (or absent).
//
// The BFast runtime image deployed on 2026-12-10 wraps each `onGuard` as a single function
// (telemetry/runtime.mjs bfastGuard). A route whose onGuard was an array answered
// 500 "handler is not a function" before any guard ran: on 2026-12-12 that was 295 + every
// routeGuard(method, [..]) route in production (events, admin money, B2B, communications, KYC…).
// src/shared/route-guard.mjs chain() composes a list into one function; this spec keeps it that way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { chain, guardList, routeGuard } from '../src/shared/route-guard.mjs';

const functionsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'functions');

test('every exported route has a single-function onGuard (or none)', async () => {
  const offenders = [];
  let routes = 0;
  for (const file of readdirSync(functionsDir).filter(f => f.endsWith('.mjs')).sort()) {
    const mod = await import(pathToFileURL(join(functionsDir, file)).href);
    for (const [name, route] of Object.entries(mod)) {
      if (!route || typeof route !== 'object' || !('onRequest' in route)) continue;
      routes += 1;
      if (route.onGuard !== undefined && typeof route.onGuard !== 'function') offenders.push(`${file}:${name} ${String(route.method).toUpperCase()} ${route.path}`);
    }
  }
  assert.ok(routes > 1000, `found ${routes} routes; the sweep must see the whole API`);
  assert.deepEqual(offenders, [], `onGuard must be one function (use chain(...) from src/shared/route-guard.mjs):\n${offenders.join('\n')}`);
});

const fakeRes = () => ({ statusCode: 200, body: undefined, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });

test('chain runs guards in order and calls next once at the end', async () => {
  const seen = [];
  const g = name => (req, res, next) => { seen.push(name); next(); };
  const guard = chain(g('a'), [g('b'), g('c')]);
  let nexts = 0;
  guard({}, fakeRes(), err => { assert.equal(err, undefined); nexts += 1; });
  assert.deepEqual(seen, ['a', 'b', 'c']);
  assert.equal(nexts, 1);
  assert.equal(guard.guards.length, 3);
});

test('chain stops when a guard answers and does not call next', () => {
  const seen = [];
  const deny = (req, res) => { seen.push('deny'); res.status(403).json({ error: 'forbidden' }); };
  const after = (req, res, next) => { seen.push('after'); next(); };
  const res = fakeRes();
  let nexts = 0;
  chain(deny, after)({}, res, () => { nexts += 1; });
  assert.deepEqual(seen, ['deny']);
  assert.equal(res.statusCode, 403);
  assert.equal(nexts, 0);
});

test('chain waits for async guards before the next one runs', async () => {
  const seen = [];
  const slow = async (req, res, next) => { await new Promise(r => setTimeout(r, 5)); seen.push('slow'); next(); };
  const fast = (req, res, next) => { seen.push('fast'); next(); };
  await new Promise(resolve => chain(slow, fast)({}, fakeRes(), resolve));
  assert.deepEqual(seen, ['slow', 'fast']);
});

test('chain passes next(err), a thrown error and a rejected promise to the outer next exactly once', async () => {
  const boom = new Error('boom');
  const viaNext = (req, res, next) => next(boom);
  const throws = () => { throw boom; };
  const rejects = async () => { throw boom; };
  const never = () => assert.fail('a guard after a failure must not run');
  for (const failing of [viaNext, throws, rejects]) {
    const errors = [];
    chain(failing, never)({}, fakeRes(), err => errors.push(err));
    await new Promise(r => setImmediate(r));
    assert.deepEqual(errors, [boom]);
  }
});

test('chain returns nothing to Express (no second error path through a returned promise)', () => {
  const out = chain(async (req, res, next) => next())({}, fakeRes(), () => {});
  assert.equal(out, undefined);
});

test('chain flattens nested chains and refuses non-functions', () => {
  const a = (req, res, next) => next();
  const b = (req, res, next) => next();
  assert.equal(chain(chain(a, b), a).guards.length, 3);
  assert.throws(() => chain(a, null), /chain: guards must be functions/);
  assert.throws(() => chain(), /chain: guards must be functions/);
});

test('routeGuard with a list returns one function whose parts stay method- and path-scoped', () => {
  const seen = [];
  const deny = (req, res) => { seen.push('deny'); res.status(403).json({ error: 'forbidden' }); };
  const guard = routeGuard('post', [deny]);
  assert.equal(typeof guard, 'function');
  assert.equal(guardList(guard).length, 1);
  assert.deepEqual(guardList(guard)[0].routeMethods, ['POST']);
  // A GET on the same mount passes through untouched; a POST on the route itself is denied.
  let passed = 0;
  guard({ method: 'GET', baseUrl: '/x', path: '/' }, fakeRes(), () => { passed += 1; });
  const res = fakeRes();
  guard({ method: 'POST', baseUrl: '/x', path: '/' }, res, () => { passed += 1; });
  assert.equal(passed, 1);
  assert.equal(res.statusCode, 403);
  assert.deepEqual(seen, ['deny']);
  // A single guard (not a list) keeps its old shape.
  assert.equal(typeof routeGuard('get', deny), 'function');
  assert.equal(routeGuard('get', deny).guards, undefined);
});

test('guardList reads a chain, a single guard, an old-style array or nothing', () => {
  const a = (req, res, next) => next();
  const b = (req, res, next) => next();
  assert.deepEqual(guardList(chain(a, b)), [a, b]);
  assert.deepEqual(guardList(a), [a]);
  assert.deepEqual(guardList([a, b]), [a, b]);
  assert.deepEqual(guardList(undefined), []);
});
