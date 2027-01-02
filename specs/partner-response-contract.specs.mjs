// P7.0 closure §5: the partner response contract check (runs in CI with every backend spec).
//
// Every partner commercial endpoint family (centre, billing, add-ons, usage, plans, provider payments) answers through an
// explicit allow-list. Under the test runner on the isolated CI database an unlisted key is an ERROR, so every partner
// spec that reads a partner route is itself a contract check: a field added to a service fails CI until it is reviewed
// and listed (or withheld). This file checks the lists and the mechanism.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const C = await import('../src/shared/partner-response-contract.mjs');
const { PARTNER_ALLOWED_KEYS } = await import('../src/shared/partner-response-allowlist.mjs');
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('the allow-lists: one per partner family, sorted, no duplicates, never a denied key, never a data key', () => {
  assert.deepEqual([...C.PARTNER_RESPONSE_GROUPS].sort(), ['addons', 'billing', 'centre', 'plans', 'provider', 'usage']);
  for (const [group, keys] of Object.entries(PARTNER_ALLOWED_KEYS)) {
    assert.ok(Object.isFrozen(keys), `${group} is frozen`);
    assert.deepEqual([...keys], [...keys].sort(), `${group} is sorted`);
    assert.equal(new Set(keys).size, keys.length, `${group} has no duplicates`);
    for (const k of keys) {
      assert.equal(C.PARTNER_INTERNAL_KEYS.has(k), false, `${group}: "${k}" is denied and cannot be allowed`);
      assert.equal(C.PARTNER_DATA_KEY.test(k), false, `${group}: "${k}" is a data key, not a field`);
    }
  }
  // Staff and internal identifiers found in the P7.0 review stay withheld.
  for (const k of ['submittedBy', 'raisedBy', 'correlationId', 'idempotencyKey', 'authorizationRef', 'billingAccountId', 'requestId', 'overrideId', 'cohortId']) {
    assert.ok(C.PARTNER_INTERNAL_KEYS.has(k), k);
  }
});

test('the mechanism: listed keys and data keys pass, denied keys go at any depth, an unlisted key fails the test run (strict)', () => {
  assert.equal(C.partnerContractMode(), 'strict', 'specs on the isolated CI database run the contract strictly');
  for (const k of ['status', 'features', 'openInvoices', 'id', 'totalTzs', 'money', 'netTzs']) assert.ok(PARTNER_ALLOWED_KEYS.centre.includes(k), k);
  const ok = C.partnerContract({ status: 'active', features: { 'gym.photos': true, '*': true }, openInvoices: [{ id: 'inv_1', totalTzs: 1, requestId: 'pfr_x', money: [{ submittedBy: 'u_staff', netTzs: 1 }] }] }, 'centre');
  assert.deepEqual(ok, { status: 'active', features: { 'gym.photos': true, '*': true }, openInvoices: [{ id: 'inv_1', totalTzs: 1, money: [{ netTzs: 1 }] }] });
  assert.throws(() => C.partnerContract({ status: 'active', brandNewInternalField: 'x' }, 'billing'), err => err.code === 'partner_contract_unlisted_key' && /brandNewInternalField/.test(err.message));
  assert.throws(() => C.partnerContract({ a: 1 }, 'nope'), /unknown partner response group/);
  // Families are separate: a usage-only field is not allowed on a plans answer.
  assert.ok(PARTNER_ALLOWED_KEYS.usage.includes('meterId')); assert.equal(PARTNER_ALLOWED_KEYS.plans.includes('meterId'), false);
  assert.throws(() => C.partnerContract({ meterId: 'm' }, 'plans'));
});

test('outside the test runner an unlisted key is withheld (never sent) and only its name is logged; record mode writes names only', () => {
  assert.equal(C.partnerContractMode({ FITFLEX_USE_CI_DB: '1' }), 'drop', 'no test runner: drop');
  assert.equal(C.partnerContractMode({}), 'drop');
  assert.equal(C.partnerContractMode({ PARTNER_CONTRACT_STRICT: '1' }), 'strict');
  assert.equal(C.partnerContractMode({ FITFLEX_USE_CI_DB: '1', NODE_TEST_CONTEXT: 'child', PARTNER_CONTRACT_STRICT: '0' }), 'drop');
  const saved = { ...process.env };
  const warn = console.warn; const lines = [];
  console.warn = (...a) => lines.push(a.join(' '));
  try {
    process.env.PARTNER_CONTRACT_STRICT = '0';
    assert.deepEqual(C.partnerContract({ status: 'x', secretValueField: 'SECRET-VALUE' }, 'centre'), { status: 'x' });
    assert.ok(lines.some(l => l.includes('centre:secretValueField')) && !lines.some(l => l.includes('SECRET-VALUE')));
    const rec = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pcc-')), 'rec.tsv');
    process.env.PARTNER_CONTRACT_RECORD = rec;
    C.partnerContract({ status: 'x', recordedField: 'SECRET-VALUE' }, 'usage');
    assert.equal(fs.readFileSync(rec, 'utf8'), 'usage\trecordedField\n');
  } finally {
    console.warn = warn;
    for (const k of ['PARTNER_CONTRACT_STRICT', 'PARTNER_CONTRACT_RECORD']) { if (k in saved) process.env[k] = saved[k]; else delete process.env[k]; }
  }
});

test('every partner route file answers through a named family (no ungrouped partnerContract call)', () => {
  const dir = path.join(root, 'functions');
  const files = fs.readdirSync(dir).filter(f => /^partner-.*\.mjs$/.test(f));
  const users = [];
  for (const f of files) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    if (!src.includes('partnerContract')) continue;
    users.push(f);
    assert.equal(/partnerContract\(\s*[a-zA-Z_.]+\s*\)/.test(src), false, `${f} calls partnerContract without a family`);
  }
  for (const f of ['partner-addons.mjs', 'partner-billing.mjs', 'partner-centre.mjs', 'partner-plans.mjs', 'partner-provider-payments.mjs', 'partner-usage.mjs']) assert.ok(users.includes(f), f);
});

test('P7.0 final acceptance (independent re-review M-1, M-2): refusals lose internal keys too; provider cost and the internal payment request never reach a partner', () => {
  const refusal = C.partnerErrorBody({ error: 'covered_by_commercial_arrangement', status: 409, arrangementId: 'arr_1', reason: 'x', detail: { billingAccountId: 'pba_1', field: 'plan' } });
  assert.deepEqual(refusal, { error: 'covered_by_commercial_arrangement', status: 409, reason: 'x', detail: { field: 'plan' } });
  for (const k of ['providerCostTzs', 'paymentRequestId']) {
    assert.ok(C.PARTNER_INTERNAL_KEYS.has(k), k);
    for (const [g, keys] of Object.entries(PARTNER_ALLOWED_KEYS)) assert.equal(keys.includes(k), false, `${g}:${k}`);
  }
  assert.deepEqual(C.partnerContract({ rows: [{ id: 'e1', providerCostTzs: 12 }] }, 'usage'), { rows: [{ id: 'e1' }] });
  assert.deepEqual(C.partnerContract({ notice: { id: 'n1', paymentRequestId: 'pr_1' } }, 'billing'), { notice: { id: 'n1' } });
  // Every partner route file passes a refusal through partnerErrorBody (no raw `o?.error ? o :` bypass).
  const dir = path.join(root, 'functions');
  for (const f of ['partner-addons.mjs', 'partner-billing.mjs', 'partner-centre.mjs', 'partner-plans.mjs', 'partner-provider-payments.mjs', 'partner-usage.mjs']) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.equal(/(\w+)\?\.error \? \1 :/.test(src), false, `${f} returns a refusal unfiltered`);
    assert.ok(src.includes('partnerErrorBody('), f);
  }
});
