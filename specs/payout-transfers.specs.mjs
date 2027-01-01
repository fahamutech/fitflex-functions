// Statements paid through AzamPay: money goes at most once, and a statement is paid only when AzamPay (or a second
// person with evidence) says it went. AzamPay is faked; the statements, guards and locks are the real ones.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash, generateKeyPairSync, privateDecrypt, constants } from 'node:crypto';
import { db } from '../src/infra/knex-store.mjs';
import { ensureInit } from '../functions/index.mjs';
import { createSettlementWorkflowService } from '../src/services/settlement-workflow-service.mjs';
import { createStatementWorkflow } from '../src/services/partner-statement-workflow.mjs';
import { createPayoutTransferService, sameHolder, NOT_PAID_AFTER_MS, STALE_SENDING_MS } from '../src/services/payout-transfer-service.mjs';
import { AzamPayError, createAzamPayClient, disburseChecksum, payoutBankFor, payoutOutcomeOf, parsePayoutCallback } from '../src/integrations/payments/azampay.mjs';
import { payoutCallbackAllowed } from '../src/bootstrap/services.mjs';
import * as routes from '../functions/payout-transfers.mjs';

await ensureInit();
const uid = (p) => `${p}_${randomUUID().slice(0, 8)}`;
const MSISDN = '0754000777';
let clock = new Date('2026-12-23T09:00:00Z');
const now = () => clock;

// ── a fake AzamPay and everything around the service ────────────────────────
function world({ client = {}, eligibility = {}, ...over } = {}) {
  const calls = { disburse: [], lookup: [], raised: [], cleared: [] };
  const destination = { kind: 'verified_account', ownerId: 'o', kycCaseId: 'k', accountId: 'acc-1', method: 'mobile_money', provider: 'mpesa', accountName: 'Asha Juma', accountLast4: '0777', ...eligibility };
  const check = async () => (eligibility.refuse ? { ok: false, reason: eligibility.refuse } : { ok: true, destination });
  const payoutEligibility = { forGym: check, forTrainer: check, forVendor: check };
  const fake = {
    payoutsConfigured: () => true,
    nameLookup: async (a) => { calls.lookup.push(a); return { found: true, name: 'ASHA JUMA' }; },
    disburse: async (a) => { calls.disburse.push(a); return { pgReferenceId: `pg_${a.externalReferenceId}`, message: 'in process' }; },
    payoutStatus: async () => ({ outcome: null, amountGiven: false }),
    ...client,
  };
  const paidHook = [];
  const partner = (type) => createStatementWorkflow({ db,
    table: type === 'trainer' ? 'TrainerSettlement' : 'VendorSettlement', lineTable: type === 'trainer' ? 'TrainerSettlementLine' : 'VendorSettlementLine',
    lineKey: type === 'trainer' ? 'trainerSettlementId' : 'vendorSettlementId', auditPrefix: `${type}_settlement`, payoutCheck: check, now,
    onPaid: async (s) => { paidHook.push(s.id); },
  });
  const workflows = { gym: createSettlementWorkflowService({ payoutEligibility, now }), trainer: partner('trainer'), vendor: partner('vendor') };
  const svc = createPayoutTransferService({
    db, client: fake, environment: 'live', eligibility: payoutEligibility, workflows, now,
    accounts: { findAsync: async (f) => [{ id: 'acc-1', provider: destination.provider, accountName: destination.accountName, accountNumber: MSISDN }].find(f) ?? null },
    ops: { raise: async (e) => { calls.raised.push(e); }, clear: async (k) => { calls.cleared.push(k); } },
    enabled: () => true, callbackReady: () => true, logger: { error() {}, warn() {} }, ...over,
  });
  return { svc, calls, workflows, paidHook, fake, raised: (key) => calls.raised.filter((e) => e.dedupeKey.startsWith(`payout_transfer:${key}:`)) };
}
const TABLES = { gym: 'GymSettlement', trainer: 'TrainerSettlement', vendor: 'VendorSettlement' };
const snapshot = JSON.stringify({ kind: 'verified_account', accountId: 'acc-1' });
let week = 0;

/** A payable statement of each kind, approved by 'approver'. */
async function statement(type, { amount = 17000, ...extra } = {}) {
  const id = uid(`st_${type}`);
  week += 1;
  const start = new Date(Date.UTC(2020, 0, 6 + 7 * week)).toISOString().slice(0, 10);
  const end = new Date(Date.UTC(2020, 0, 12 + 7 * week)).toISOString().slice(0, 10);
  const base = { id, periodStartDate: start, periodEndDate: end, status: 'payable', finalNetTzs: amount, submittedBy: 'submitter', submittedAt: clock, approvedBy: 'approver', approvedAt: clock, payableAt: clock, destinationSnapshot: snapshot, createdAt: clock, updatedAt: clock };
  await STATEMENT[type](base, extra);
  return id;
}
const STATEMENT = {
  trainer: (base, extra) => db('TrainerSettlement').insert({ ...base, trainerId: uid('trn'), ...extra }),
  vendor: (base, extra) => db('VendorSettlement').insert({ ...base, vendorId: uid('vnd'), ...extra }),
  // A gym statement starts as a draft of a draft run and is walked to payable: the database allows nothing else.
  gym: async (base) => {
    const gymId = uid('gym'); const runId = uid('run');
    // One live run per period is allowed, and these stay: a random long-gone month never meets another run's.
    const month = `${1000 + Math.floor(Math.random() * 900)}-${String(1 + Math.floor(Math.random() * 12)).padStart(2, '0')}`;
    const period = { periodStartDate: `${month}-01`, periodEndDate: `${month}-28` };
    await db('Gym').insert({ id: gymId, name: 'Payout Gym', tier: 'standard', status: 'active', location: 'Masaki', updatedAt: clock });
    await db('SettlementRun').insert({ id: runId, mode: 'live', ...period, status: 'draft', engineVersion: 'settlement-engine/1' });
    await db('GymSettlement').insert({ id: base.id, runId, mode: 'live', gymId, ...period, preliminaryTzs: base.finalNetTzs, finalNetTzs: base.finalNetTzs });
    const step = (patch) => db('GymSettlement').where({ id: base.id }).update(patch);
    await step({ status: 'submitted', submittedBy: 'submitter', submittedAt: clock });
    await step({ status: 'approved', approvedBy: 'approver', approvedAt: clock });
    await step({ status: 'payable', payableAt: clock, destinationSnapshot: snapshot });
  },
};
// Transfers are never deleted; the ones left open would be followed by a later run of the job.
after(() => db('PayoutTransfer').whereIn('requestedBy', ['payer', 'payer2']).whereIn('status', ['sending', 'sent', 'unknown']).update({ status: 'failed', finishedAt: new Date() }));

const read = (type, id) => db(TABLES[type]).where({ id }).first();
const row = (id) => db('PayoutTransfer').where({ id }).first();
const callback = (t, over = {}) => ({ initiatorReferenceId: t.reference, pgReferenceId: t.pgReferenceId ?? `pg_${t.reference}`, fspReferenceId: 'FSP1', amount: t.amountTzs, status: 'success', message: 'ok', operator: 'Vodacom', ...over });
const sendOne = async (w, type = 'trainer', opts) => {
  const statementId = await statement(type, opts);
  const out = await w.svc.send({ statementType: type, statementId, actorId: 'payer' });
  return { statementId, out, transfer: out.transfer };
};

// ── AzamPay's payout contract ───────────────────────────────────────────────
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 1024, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs1', format: 'pem' } });
/** Undo the encryption without PKCS#1 unpadding (newer Node refuses it) and take the message after the padding. */
const opened = (checksum) => {
  const raw = privateDecrypt({ key: privateKey, padding: constants.RSA_NO_PADDING }, Buffer.from(checksum, 'base64'));
  assert.deepEqual([raw[0], raw[1]], [0, 2], 'PKCS#1 v1.5 encryption padding');
  return raw.subarray(raw.indexOf(0, 2) + 1);
};
const sha = (t) => createHash('sha512').update(t).digest();

test('checksum: the raw SHA-512 digest under RSA PKCS#1', () => {
  assert.deepEqual(opened(disburseChecksum('abc', publicKey)), sha('abc'));
});

test('client: a payout sends one time in the body and the checksum, FUND, TZS and AzamPay\'s own network names', async () => {
  const seen = [];
  const fetchFn = async (url, init) => {
    const u = new URL(url); const body = init.body ? JSON.parse(init.body) : null; seen.push({ path: u.pathname, body, query: u.searchParams });
    const reply = (o) => ({ ok: true, status: 200, text: async () => JSON.stringify(o) });
    if (u.pathname.endsWith('GenerateToken')) return reply({ data: { accessToken: 't', expire: '2030-01-01T00:00:00Z' } });
    if (u.pathname.endsWith('namelookup')) return reply({ fname: 'ASHA', lname: 'JUMA', status: true });
    if (u.pathname.endsWith('transactionstatus')) return reply({ success: true, message: 'found' });
    return reply({ success: true, pgReferenceId: 'pg9', message: 'processing' });
  };
  const settings = { appName: 'a', clientId: 'c', clientSecret: 's', environment: 'sandbox', hosts: { auth: 'https://a.test', checkout: 'https://c.test', disburse: 'https://d.test' }, disbursePublicKey: publicKey, disburseSource: { accountNumber: '255700000001', fullName: 'FitFlex', bankName: 'Azampesa' } };
  const c = createAzamPayClient({ settings, fetchFn, now: () => 1_766_480_000_500 });
  assert.deepEqual(await c.nameLookup({ bankName: 'Vodacom', accountNumber: '255754000777' }), { found: true, name: 'ASHA JUMA' });
  assert.deepEqual(opened(seen.at(-1).body.checksum), sha('Vodacom255754000777'));
  await c.disburse({ destination: { fullName: 'Asha Juma', bankName: 'Vodacom', accountNumber: '255754000777' }, amountTzs: 17000, externalReferenceId: 'ffp1' });
  const { body } = seen.at(-1);
  assert.deepEqual(body.transferDetails, { type: 'FUND', amount: 17000, dateInEpoch: 1_766_480_000 });
  assert.deepEqual(body.destination, { countryCode: 'TZ', fullName: 'Asha Juma', bankName: 'Vodacom', accountNumber: '255754000777', currency: 'TZS' });
  assert.deepEqual(opened(body.checksum), sha('255700000001255754000777TZS170001766480000ffp1'));
  // "success: true" only says the query worked.
  assert.equal((await c.payoutStatus({ pgReferenceId: 'pg9', bankName: 'Vodacom' })).outcome, null);
  assert.deepEqual(['mpesa', 'mixx', 'airtel_money', 'halopesa', 'CRDB', null].map(payoutBankFor), ['Vodacom', 'Yas', 'Airtel', 'Halotel', null, null]);
});

test('only a plain refusal means the money did not go; everything else is unknown', () => {
  const e = (o) => payoutOutcomeOf(new AzamPayError('x', o));
  assert.equal(e({ code: 'rejected', status: 422, body: { message: 'Insufficient balance', statusCode: 400 } }), 'not_sent');
  assert.equal(e({ code: 'provider_error', status: 400 }), 'not_sent');
  assert.equal(payoutOutcomeOf(Object.assign(new AzamPayError('no token', { code: 'unreachable' }), { beforeSend: true })), 'not_sent');
  for (const o of [{ code: 'unreachable', timedOut: true }, { code: 'provider_error', status: 500 }, { code: 'provider_error', status: 403 }, { code: 'no_reference' },
    { code: 'rejected', status: 422, body: { message: 'Duplicate external reference' } }, { code: 'provider_error', status: 400, body: { message: 'duplicate reference' } }, { code: 'rejected', status: 422, body: { statusCode: 500 } }]) {
    assert.equal(e(o), 'unknown', JSON.stringify(o));
  }
  assert.equal(payoutOutcomeOf(new TypeError('boom')), 'unknown');
});

test('a callback is read strictly; names match on two words', () => {
  assert.equal(parsePayoutCallback({ status: 'SUCCESS', amount: '17000' }).outcome, 'success');
  assert.equal(parsePayoutCallback({ status: 'pending' }).outcome, null);
  assert.equal(parsePayoutCallback(null).reference, null);
  assert.equal(sameHolder('Asha Juma', 'JUMA, ASHA ALLY'), true);
  assert.equal(sameHolder('Asha Juma', 'ASHA MUSHI'), false);
  assert.equal(sameHolder('Iron Gym Ltd', 'ASHA JUMA'), false);
  assert.equal(sameHolder('', ''), false);
});

// ── the path, for each kind of statement ────────────────────────────────────
for (const type of ['gym', 'trainer', 'vendor']) {
  test(`${type}: accepted is not paid; the callback pays the statement once, with AzamPay's reference`, async () => {
    const w = world();
    const { statementId, out, transfer } = await sendOne(w, type);
    assert.equal(out.error, undefined, JSON.stringify(out));
    assert.equal(transfer.status, 'sent');
    assert.match(transfer.reference, /^[a-z0-9]{1,30}$/);
    assert.equal((await read(type, statementId)).status, 'payable');
    assert.deepEqual(w.calls.disburse[0].destination, { fullName: 'ASHA JUMA', bankName: 'Vodacom', accountNumber: '255754000777' });
    assert.ok(!JSON.stringify(await row(transfer.id)).includes('754000777'), 'the account number is not stored');
    // Neither paid by hand, held, nor sent again meanwhile.
    assert.equal((await w.workflows[type].pay({ id: statementId, paymentReference: 'X', actorId: 'payer' })).error, 'transfer_in_progress');
    assert.equal((await w.workflows[type].hold({ id: statementId, reason: 'wait', actorId: 'payer' })).error, 'transfer_in_progress');
    assert.equal((await w.svc.send({ statementType: type, statementId, actorId: 'payer' })).error, 'transfer_in_progress');

    assert.deepEqual(await w.svc.handleCallback(callback(transfer)), { status: 'succeeded', settled: true });
    await w.svc.handleCallback(callback(transfer));
    const s = await read(type, statementId);
    assert.deepEqual([s.status, s.paymentReference, s.paidBy], ['paid', transfer.pgReferenceId, 'payer']);
    assert.ok((await row(transfer.id)).settledAt);
    if (type === 'gym') assert.equal((await db('GymPayout').where({ gymSettlementId: statementId })).length, 1);
    else assert.deepEqual(w.paidHook, [statementId]);
    assert.equal(w.calls.disburse.length, 1);
  });

  test(`${type}: the database itself refuses to move a statement with an open transfer`, async () => {
    const w = world();
    const { statementId } = await sendOne(w, type);
    for (const status of ['approved', 'paid']) {
      await assert.rejects(db(TABLES[type]).where({ id: statementId }).update({ status }), (e) => e.code === 'P0001', status);
    }
  });
}

test('two people press send together: one transfer, one call to AzamPay', async () => {
  const w = world();
  const statementId = await statement('trainer');
  const both = await Promise.all(['payer', 'payer2'].map((actorId) => w.svc.send({ statementType: 'trainer', statementId, actorId })));
  assert.equal(both.filter((r) => r.transfer).length, 1);
  assert.equal(both.find((r) => r.error).error, 'transfer_in_progress');
  assert.equal(w.calls.disburse.length, 1);
});

test('who may send, and what: refused before AzamPay is called', async () => {
  const cases = [
    [{}, {}, { actorId: 'approver' }, 'cannot_pay_own_approval'],
    [{}, { approvedBy: null }, {}, 'approver_unknown'],
    [{}, { status: 'approved' }, {}, 'invalid_status'],
    [{}, { amount: 5_000_001 }, {}, 'above_transfer_limit'],
    [{}, { destinationSnapshot: JSON.stringify({ accountId: 'other' }) }, {}, 'payout_account_changed'],
    [{ eligibility: { refuse: 'kyc_expired' } }, {}, {}, 'not_payable'],
    [{ eligibility: { kind: 'legacy_grace' } }, {}, {}, 'verified_account_required'],
    [{ eligibility: { method: 'bank' } }, {}, {}, 'mobile_money_only'],
    [{ eligibility: { provider: 'unknown' } }, {}, {}, 'payout_account_unsupported'],
    [{ enabled: () => false }, {}, {}, 'feature_disabled'],
    [{ callbackReady: () => false }, {}, {}, 'payouts_not_configured'],
    [{ environment: 'sandbox' }, {}, {}, 'sandbox_payouts_off'],
    [{ client: { nameLookup: async () => { throw new Error('down'); } } }, {}, {}, 'name_lookup_failed'],
    [{ client: { nameLookup: async () => ({ found: false, name: null }) } }, {}, {}, 'wallet_not_found'],
  ];
  for (const [opts, st, args, error] of cases) {
    const w = world(opts);
    const statementId = await statement('trainer', st);
    const out = await w.svc.send({ statementType: 'trainer', statementId, actorId: 'payer', ...args });
    assert.equal(out.error, error, `${error}: ${JSON.stringify(out)}`);
    assert.equal(w.calls.disburse.length, 0, error);
    assert.equal(await db('PayoutTransfer').where({ statementId }).first(), undefined, error);
  }
  assert.equal((await world().svc.send({ statementType: 'constructor', statementId: 'x', actorId: 'p' })).error, 'invalid_statement');
});

test('a wallet in another name is sent only when that exact name is confirmed', async () => {
  const w = world({ client: { nameLookup: async () => ({ found: true, name: 'NEEMA MUSHI' }) } });
  const statementId = await statement('trainer');
  const args = { statementType: 'trainer', statementId, actorId: 'payer' };
  const refused = await w.svc.send(args);
  assert.deepEqual([refused.error, refused.registeredName], ['name_mismatch', 'NEEMA MUSHI']);
  assert.equal((await w.svc.send({ ...args, confirmedName: 'SOMEONE ELSE' })).error, 'name_mismatch');
  assert.equal((await w.svc.send({ ...args, confirmedName: 'NEEMA MUSHI' })).transfer.status, 'sent');
});

test('a plain refusal is failed and the statement can be sent again under a new reference', async () => {
  let refuse = true;
  const w = world({ client: { disburse: async (a) => { if (refuse) throw new AzamPayError('no', { code: 'rejected', status: 422, body: { message: 'Insufficient balance' } }); return { pgReferenceId: `pg_${a.externalReferenceId}`, message: null }; } } });
  const { statementId, transfer } = await sendOne(w);
  assert.deepEqual([transfer.status, transfer.failureReason], ['failed', 'Insufficient balance']);
  refuse = false;
  const again = (await w.svc.send({ statementType: 'trainer', statementId, actorId: 'payer' })).transfer;
  assert.equal(again.status, 'sent');
  assert.notEqual(again.reference, transfer.reference);

  // The first one turns out to have gone: nothing is overwritten, operations are told at once.
  await w.svc.handleCallback(callback(await row(transfer.id)));
  assert.equal((await row(transfer.id)).status, 'failed');
  assert.equal(w.raised('paid_twice').length, 1);
});

test('no clear answer is unknown: not sent again, and the callback still settles it', async () => {
  const w = world({ client: { disburse: async () => { throw new AzamPayError('slow', { code: 'unreachable', timedOut: true }); } } });
  const { statementId, transfer } = await sendOne(w, 'vendor');
  assert.equal(transfer.status, 'unknown');
  assert.equal(w.raised('unclear').length, 1);
  assert.equal((await w.svc.send({ statementType: 'vendor', statementId, actorId: 'payer' })).error, 'transfer_in_progress');
  await w.svc.handleCallback(callback(transfer, { pgReferenceId: `late_${transfer.reference}` }));
  assert.equal((await read('vendor', statementId)).status, 'paid');
});

test('the callback arriving before AzamPay\'s answer is kept', async () => {
  const w = world({ client: { disburse: async (a) => {
    const t = await db('PayoutTransfer').where({ reference: a.externalReferenceId }).first();
    await w.svc.handleCallback(callback(t));
    return { pgReferenceId: `pg_${a.externalReferenceId}`, message: 'ok' };
  } } });
  const { statementId, transfer } = await sendOne(w);
  assert.equal(transfer.status, 'succeeded');
  assert.equal((await read('trainer', statementId)).status, 'paid');
});

test('a callback that does not match changes nothing and is reported', async () => {
  const w = world();
  const { statementId, transfer } = await sendOne(w);
  for (const [over, mismatch] of [[{ amount: 16999 }, 'amount'], [{ amount: null }, 'amount'], [{ pgReferenceId: 'other' }, 'pg_reference'], [{ pgReferenceId: null }, 'pg_reference']]) {
    assert.equal((await w.svc.handleCallback(callback(transfer, over))).mismatch, mismatch);
  }
  assert.equal((await w.svc.handleCallback(callback(transfer, { initiatorReferenceId: 'nobody' }))).ignored, 'unknown_reference');
  assert.equal((await w.svc.handleCallback(callback(transfer, { status: 'pending' }))).ignored, 'not_understood');
  assert.equal((await row(transfer.id)).status, 'sent');
  assert.equal((await read('trainer', statementId)).status, 'payable');
  assert.ok(w.raised('mismatch').length >= 4);
});

test('a failure after success changes nothing and is reported', async () => {
  const w = world();
  const { statementId, transfer } = await sendOne(w);
  await w.svc.handleCallback(callback(transfer));
  await w.svc.handleCallback(callback(transfer, { status: 'failure' }));
  assert.equal((await row(transfer.id)).status, 'succeeded');
  assert.equal((await read('trainer', statementId)).status, 'paid');
  assert.equal(w.raised('contradiction').length, 1);
});

test('status query: only an explicit outcome for the same amount counts', async () => {
  let answer = { outcome: null, amountGiven: false };
  const w = world({ client: { payoutStatus: async () => answer } });
  const { statementId, transfer } = await sendOne(w);
  assert.equal((await w.svc.check({ id: transfer.id })).answer, 'still_processing');
  answer = { outcome: 'success', amountGiven: true, amountTzs: 1 };
  assert.equal((await w.svc.check({ id: transfer.id })).answer, 'amount_mismatch');
  assert.equal((await read('trainer', statementId)).status, 'payable');
  answer = { outcome: 'success', amountGiven: true, amountTzs: 17000 };
  assert.equal((await w.svc.check({ id: transfer.id })).transfer.confirmedBy, 'status_query');
  assert.equal((await read('trainer', statementId)).status, 'paid');
});

test('resolving by hand: another person, with evidence, and "not paid" only after a day', async () => {
  const w = world({ client: { disburse: async () => { throw new AzamPayError('slow', { code: 'unreachable' }); } } });
  const a = await sendOne(w); const b = await sendOne(w);
  const said = 'AzamPay support confirmed by email';
  assert.equal((await w.svc.resolve({ id: a.transfer.id, outcome: 'paid', evidence: said, paymentReference: 'MP1', actorId: 'payer' })).error, 'cannot_resolve_own_transfer');
  assert.equal((await w.svc.resolve({ id: a.transfer.id, outcome: 'paid', evidence: 'ok', paymentReference: 'MP1', actorId: 'boss' })).error, 'evidence_required');
  assert.equal((await w.svc.resolve({ id: a.transfer.id, outcome: 'paid', evidence: said, actorId: 'boss' })).error, 'payment_reference_required');
  assert.equal((await w.svc.resolve({ id: a.transfer.id, outcome: 'paid', evidence: said, paymentReference: 'MP1', actorId: 'boss' })).transfer.status, 'succeeded');
  assert.equal((await read('trainer', a.statementId)).paymentReference, 'MP1');
  assert.equal((await w.svc.resolve({ id: b.transfer.id, outcome: 'not_paid', evidence: said, actorId: 'boss' })).error, 'too_early');
  const before = clock;
  clock = new Date(+clock + NOT_PAID_AFTER_MS);
  try {
    assert.equal((await w.svc.resolve({ id: b.transfer.id, outcome: 'not_paid', evidence: said, actorId: 'boss' })).transfer.status, 'failed');
    assert.equal((await w.workflows.trainer.pay({ id: b.statementId, paymentReference: 'HAND1', actorId: 'payer' })).statement.status, 'paid');
  } finally { clock = before; }
});

test('the job: an interrupted send becomes unknown, a success not yet settled is settled, silence is reported', async () => {
  const w = world();
  const quiet = await sendOne(w); const lost = await sendOne(w); const gap = await sendOne(w);
  await db('PayoutTransfer').where({ id: lost.transfer.id }).update({ status: 'unknown', pgReferenceId: null });
  // As if the server stopped right after recording the success.
  await db('PayoutTransfer').where({ id: gap.transfer.id }).update({ status: 'succeeded', finishedAt: clock });
  const stuck = await statement('trainer');
  await db('PayoutTransfer').insert({ id: uid('ptr'), reference: uid('ffpx').replace('_', ''), statementType: 'trainer', statementId: stuck, amountTzs: 17000, environment: 'live', bankName: 'Vodacom', accountId: 'acc-1', accountLast4: '0777', destination: '{}', status: 'sending', requestedBy: 'payer', approvedBy: 'approver', requestedAt: clock, updatedAt: clock });
  const before = clock;
  clock = new Date(+clock + NOT_PAID_AFTER_MS + STALE_SENDING_MS);
  try { assert.ok((await w.svc.sweep()).interrupted >= 1); } finally { clock = before; }
  assert.equal((await db('PayoutTransfer').where({ statementId: stuck }).first()).status, 'unknown');
  assert.equal((await read('trainer', gap.statementId)).status, 'paid');
  const waiting = w.raised('waiting').map((e) => e.entityId);
  assert.ok(waiting.includes(quiet.transfer.id) && waiting.includes(lost.transfer.id));
  assert.equal(w.calls.disburse.length, 3, 'the job never sends money');
});

test('the record: never deleted, never re-aimed, and the sender is never the approver', async () => {
  const { transfer } = await sendOne(world());
  const q = () => db('PayoutTransfer').where({ id: transfer.id });
  await assert.rejects(q().del(), (e) => e.code === 'P0001');
  await assert.rejects(q().update({ amountTzs: 1 }), (e) => e.code === 'P0001');
  await assert.rejects(q().update({ status: 'sending' }), (e) => e.code === 'P0001');
  await assert.rejects(db('PayoutTransfer').insert({ ...(await row(transfer.id)), destination: '{}', id: uid('x'), reference: 'ffpdup1', pgReferenceId: null, statementId: 'other', approvedBy: 'payer' }), (e) => e.code === '23514');
});

// ── routes ──────────────────────────────────────────────────────────────────
const reply = () => { const r = { code: 200, body: null, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; } }; return r; };

test('routes: off by default; the callback is closed without the right secret and never logs it', async () => {
  for (const name of ['adminSendPayoutTransfer', 'adminPayoutTransfers', 'adminCheckPayoutTransfer', 'adminResolvePayoutTransfer']) {
    const res = reply();
    await routes[name].onRequest({ body: {}, query: {}, params: { id: 'x' }, user: { sub: 'a' } }, res);
    assert.deepEqual([res.code, res.body.error], [404, 'feature_disabled'], name);
    assert.ok(routes[name].onGuard, name);
  }
  const secret = 's'.repeat(40);
  const before = process.env.AZAMPAY_DISBURSE_CALLBACK_SECRET;
  try {
    delete process.env.AZAMPAY_DISBURSE_CALLBACK_SECRET;
    assert.equal(payoutCallbackAllowed(''), false);
    assert.equal(payoutCallbackAllowed(undefined), false);
    process.env.AZAMPAY_DISBURSE_CALLBACK_SECRET = 'short';
    assert.equal(payoutCallbackAllowed('short'), false);
    process.env.AZAMPAY_DISBURSE_CALLBACK_SECRET = secret;
    const wrong = reply(); const req = { params: { secret: 'nope' }, body: {}, originalUrl: '/webhooks/azampay/disbursement/nope' };
    await routes.azampayPayoutWebhook.onRequest(req, wrong);
    assert.equal(wrong.code, 403);
    assert.ok(!req.originalUrl.includes('nope'));
    const right = reply();
    await routes.azampayPayoutWebhook.onRequest({ params: { secret }, body: { status: 'nonsense' } }, right);
    assert.equal(right.code, 200);
  } finally { if (before === undefined) delete process.env.AZAMPAY_DISBURSE_CALLBACK_SECRET; else process.env.AZAMPAY_DISBURSE_CALLBACK_SECRET = before; }
});
