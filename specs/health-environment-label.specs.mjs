// D-R76: /health may declare a UAT backend; production's answer is unchanged. No database needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { health, healthBody } from '../functions/health.mjs';

const prod = { status: 'ok', service: 'fitflex-functions', version: '1.0' };

test('unset (production): the answer is exactly as before', () => {
  assert.deepEqual(healthBody({}), prod);
  assert.equal(JSON.stringify(healthBody({})), JSON.stringify(prod));
});

test('only the fixed label "uat" is reported; anything else adds nothing', () => {
  assert.deepEqual(healthBody({ FITFLEX_ENVIRONMENT_LABEL: 'uat' }), { ...prod, environment: 'uat' });
  assert.deepEqual(healthBody({ FITFLEX_ENVIRONMENT_LABEL: ' UAT ' }), { ...prod, environment: 'uat' });
  for (const v of ['production', 'prod', 'staging', 'postgres://x', '<script>', '']) {
    assert.deepEqual(healthBody({ FITFLEX_ENVIRONMENT_LABEL: v }), prod, v);
  }
});

test('the route answers 200 with the body', () => {
  const saved = process.env.FITFLEX_ENVIRONMENT_LABEL;
  try {
    for (const [v, want] of [[undefined, prod], ['uat', { ...prod, environment: 'uat' }]]) {
      if (v === undefined) delete process.env.FITFLEX_ENVIRONMENT_LABEL; else process.env.FITFLEX_ENVIRONMENT_LABEL = v;
      let code; let json;
      health.onRequest({}, { status(c) { code = c; return this; }, json(b) { json = b; return this; } });
      assert.equal(code, 200);
      assert.deepEqual(json, want);
    }
  } finally {
    if (saved === undefined) delete process.env.FITFLEX_ENVIRONMENT_LABEL; else process.env.FITFLEX_ENVIRONMENT_LABEL = saved;
  }
});
