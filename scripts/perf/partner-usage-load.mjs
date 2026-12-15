// P5a performance and concurrency measurement for partner usage (owner instruction 3 of 4, §7).
//
// RUN ONLY ON AN ISOLATED, THROW-AWAY CI DATABASE whose name starts with fitflex_ci_perf_ (checked below, and again by
// every worker). It creates its own fixtures (test users, a usage meter set, rates, allowances, authorisations, packs)
// and never touches a provider. Not part of `npm test`.
//
//   DATABASE_URL_CI=postgres://.../fitflex_ci_perf_x FITFLEX_USE_CI_DB=1 node scripts/perf/partner-usage-load.mjs \
//     --sizes 1000,10000,100000 --procs 4 --width 8 --out /path/results.json
//
// Measures, per scenario: throughput, median / p95 / p99 latency, database connections in use (sampled), lock waits
// (sampled), worker memory, outbox backlog, failures and recovery, period-closure time. No production figure is implied.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import os from 'node:os';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const dbName = String(process.env.DATABASE_URL_CI || '').split('/').pop();
if (process.env.FITFLEX_USE_CI_DB !== '1' || !/^fitflex_ci_perf_[a-z0-9_]+$/.test(dbName)) {
  console.error('refused: run only with FITFLEX_USE_CI_DB=1 and DATABASE_URL_CI naming a fitflex_ci_perf_* database'); process.exit(2);
}
const FLAGS = ['PARTNER_PLANS', 'PARTNER_COMMERCIAL', 'PARTNER_BILLING', 'PARTNER_BILLING_INVOICING', 'PARTNER_ADDONS', 'PARTNER_USAGE', 'PARTNER_USAGE_ADAPTERS', 'PARTNER_USAGE_COSTS'];
for (const f of FLAGS) process.env[f] = '1';
process.env.KYC_ENFORCEMENT = 'off';
const sizes = String(args.sizes || '1000,10000').split(',').map(Number);
const procs = Number(args.procs || 4); const width = Number(args.width || 8);
const here = path.dirname(fileURLToPath(import.meta.url));

const { ensureInit } = await import('../../functions/index.mjs');
await ensureInit();
const { db } = await import('../../src/infra/knex-store.mjs');
const { partnerBillingService: billing, partnerUsageService: usage, partnerCostService: costs, partnerAddOnService: addOns, partnerBillingLifecycle: lifecycle } = await import('../../src/bootstrap/services.mjs');
const { PROPOSED_TEST_POLICY } = await import('../../src/shared/partner-billing.mjs');
const uid = p => `${p}_${Math.random().toString(36).slice(2, 12)}`;

// ── Fixtures ────────────────────────────────────────────────────────────────
async function user(userType, extra = {}) { const id = uid(userType.slice(0, 3)); await db('User').insert({ id, userType, displayName: `PERF ${userType}`, accountStatus: 'active', updatedAt: new Date(), ...extra }); return id; }
const staff = { cfg: await user('admin', { portalUser: true }), chk: await user('admin', { portalUser: true }), fin: await user('admin', { portalUser: true }), app: await user('admin', { portalUser: true }) };
async function approved(kind, payload, finance = false) {
  const r = await billing.createRequest({ kind, payload, reason: 'Perf fixture', actor: finance ? staff.fin : staff.cfg });
  if (r.error) throw new Error(`${kind}: ${JSON.stringify(r)}`);
  const d = await billing.decideRequest({ id: r.request.id, decision: 'approve', actor: finance ? staff.app : staff.chk });
  if (d.error) throw new Error(`${kind} decide: ${JSON.stringify(d)}`);
  return d.request;
}
if (!(await db('PartnerBillingPolicyVersion').where({ status: 'approved' }).first())) await approved('billing_policy_publish', { rules: PROPOSED_TEST_POLICY });
// A TEST tax jurisdiction (18 % added on top) so that closing a period can draft invoice lines; not a tax decision.
await approved('tax_policy_publish', { jurisdiction: 'TZ-PERFTEST', treatment: 'standard', rateBps: 1800, pricesIncludeTax: false });
const freeVersion = await db('PartnerPlanVersion as v').join('PartnerPlan as p', 'p.id', 'v.planId').where({ 'p.partnerType': 'trainer', 'p.isDefault': true, 'v.status': 'approved' }).orderBy('v.version', 'desc').first('v.id');
const meters = [];
for (let i = 0; i < 5; i += 1) {
  const key = `perf.m${i}_${Math.random().toString(36).slice(2, 6)}`;
  const m = (await usage.createMeter({ key, name: `Perf meter ${i}`, partnerTypes: ['trainer'], unit: 'unit', sourceSystem: 'perf', sourceEventType: 'unit_used', actor: staff.cfg })).meter;
  const v = (await usage.saveMeterDraft({ meterId: m.id, body: { implementationStatus: 'implemented', billable: true, quantityPrecision: 0, completionRule: 'completed', reconciliationPolicy: 'internal_record' }, actor: staff.cfg })).version;
  await approved('usage_meter_version_publish', { versionId: v.id, effectiveFrom: new Date(Date.now() - 3_600_000).toISOString() });
  await approved('usage_rate_set', { meterId: m.id, unitPriceTzs: 25 });
  await approved('usage_allowance_set', { meterId: m.id, sourceType: 'plan_version', sourceId: freeVersion.id, quantity: 200, period: 'usage_period' });
  meters.push(m);
}
const ACCOUNTS = Number(args.accounts || 50);
const subjects = [];
for (let i = 0; i < ACCOUNTS; i += 1) subjects.push(await user('trainer'));
const accounts = [];
for (const s of subjects) {
  const a = await db.transaction(trx => billing.internals.ensureAccount(trx, 'trainer', s, 'perf'));
  const tj = await lifecycle.setTaxJurisdiction({ subjectType: 'trainer', subjectId: s, jurisdiction: 'TZ-PERFTEST', actor: staff.fin });
  if (tj?.error) throw new Error(`tax jurisdiction: ${JSON.stringify(tj)}`);
  accounts.push(a);
  await approved('usage_overage_authorize', { billingAccountId: a.id, capTzs: 1_000_000_000, expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(), partnerReference: 'Perf letter', includesTax: false }, true);
}
// Cost registry: one provider service per meter at a fixture rate (P5a cost estimates are part of the workload).
const prov = (await costs.createProvider({ key: `perf.prov_${Math.random().toString(36).slice(2, 6)}`, name: 'Perf provider', channel: 'sms', actor: staff.cfg })).provider;
for (const m of meters) {
  const s = (await costs.createService({ providerId: prov.id, key: `perf.${m.key.replace(/[^a-z0-9]/g, '_')}`, name: m.key, meterId: m.id, unit: 'unit', pricingCategory: 'per_unit', actor: staff.cfg })).service;
  const r = (await costs.draftRate({ serviceId: s.id, unitCost: 7.5, basis: 'fixture', actor: staff.cfg })).rate;
  await approved('cost_rate_publish', { rateVersionId: r.id, effectiveFrom: new Date(Date.now() - 3_600_000).toISOString() });
}

// ── Measurement ─────────────────────────────────────────────────────────────
function worker(task) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(here, 'partner-usage-worker.mjs'), Buffer.from(JSON.stringify(task)).toString('base64')], { env: { ...process.env, DB_POOL_IDLE_TIMEOUT_MS: '200' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('exit', (code) => {
      const line = out.split('\n').find(l => l.startsWith('RESULT '));
      if (!line) return reject(new Error(`worker exited ${code}: ${err.slice(-500)}`));
      resolve(JSON.parse(line.slice(7)));
    });
  });
}
async function sampler() {
  const s = { connMax: 0, activeMax: 0, lockWaitMax: 0, lockWaitSamples: 0, samples: 0 };
  let stop = false;
  const loop = (async () => {
    while (!stop) {
      const [c] = (await db.raw(`SELECT count(*)::int AS total, count(*) FILTER (WHERE state = 'active')::int AS active FROM pg_stat_activity WHERE datname = current_database()`)).rows;
      const [l] = (await db.raw(`SELECT count(*)::int AS waiting FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid WHERE NOT l.granted AND a.datname = current_database()`)).rows;
      s.connMax = Math.max(s.connMax, c.total); s.activeMax = Math.max(s.activeMax, c.active); s.lockWaitMax = Math.max(s.lockWaitMax, l.waiting);
      if (l.waiting > 0) s.lockWaitSamples += 1;
      s.samples += 1;
      await new Promise(r => setTimeout(r, 250));
    }
  })();
  return { stop: async () => { stop = true; await loop; return s; } };
}
const q = (xs, p) => { if (!xs.length) return null; const a = [...xs].sort((x, y) => x - y); return Math.round(a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))] * 10) / 10; };
async function scenario(name, tasks) {
  const smp = await sampler();
  const t0 = performance.now();
  const results = await Promise.all(tasks.map(worker));
  const wallMs = performance.now() - t0;
  const db_ = await smp.stop();
  const lat = results.flatMap(r => r.latencies);
  const done = results.reduce((s, r) => s + r.done, 0);
  const errors = results.reduce((s, r) => s + r.errors, 0);
  const errorCodes = results.reduce((acc, r) => { for (const [k, v] of Object.entries(r.errorCodes)) acc[k] = (acc[k] || 0) + v; return acc; }, {});
  const out = { name, processes: tasks.length, widthPerProcess: tasks[0]?.width ?? null, operations: done, errors, errorCodes, wallSeconds: Math.round(wallMs) / 1000, perSecond: Math.round((done / (wallMs / 1000)) * 10) / 10,
    latencyMs: { p50: q(lat, 50), p95: q(lat, 95), p99: q(lat, 99), max: q(lat, 100) }, db: { connectionsMax: db_.connMax, activeMax: db_.activeMax, lockWaitMax: db_.lockWaitMax, lockWaitShare: db_.samples ? Math.round((db_.lockWaitSamples / db_.samples) * 100) / 100 : 0 },
    workerRssPeakMb: Math.max(...results.map(r => r.rssPeakMb)) };
  console.log(JSON.stringify(out));
  return out;
}
const split = (n, k) => Array.from({ length: k }, (_, i) => Math.floor(n / k) + (i < n % k ? 1 : 0));
const results = { database: dbName, host: { cpus: os.cpus().length, model: os.cpus()[0]?.model, memGb: Math.round(os.totalmem() / 1073741824), node: process.version }, startedAt: new Date().toISOString(), procs, width, accounts: ACCOUNTS, scenarios: [] };
const record = async (name, n, subs, meterKeys) => {
  const run = `${name}_${Date.now()}`;
  let offset = 0;
  const tasks = split(n, procs).map((count) => { const t = { mode: 'record', run, count, offset, width, subjects: subs, meterKeys }; offset += count; return t; });
  return scenario(name, tasks);
};

for (const n of sizes.filter(x => x <= 10_000)) {
  // One hot account and meter: every event waits for the same account lock (the worst case for serialisation).
  results.scenarios.push(await record(`hot_account_${n}`, n, [subjects[0]], [meters[0].key]));
}
for (const n of sizes) {
  // Many accounts and meters at once.
  results.scenarios.push(await record(`spread_${n}`, n, subjects, meters.map(m => m.key)));
}
// Recovery: the same events again (a restart that re-reads everything): nothing new is written.
const before = Number((await db('PartnerUsageEvent').count({ c: '*' }).first()).c);
const replay = results.scenarios.find(s => s.name === `spread_${sizes[0]}`);
if (replay) {
  // Same run id is needed for a true replay: re-run the first spread scenario's keys.
  const run = (await db('PartnerUsageEvent').where('sourceEventId', 'like', `spread_${sizes[0]}_%`).first('sourceEventId')).sourceEventId.split('-')[0];
  let offset = 0;
  const tasks = split(sizes[0], procs).map((count) => { const t = { mode: 'record', run, count, offset, width, subjects, meterKeys: meters.map(m => m.key) }; offset += count; return t; });
  const r = await scenario(`replay_${sizes[0]}`, tasks);
  r.newLedgerRows = Number((await db('PartnerUsageEvent').count({ c: '*' }).first()).c) - before;
  results.scenarios.push(r);
}
// Concurrent reservations against one pack from every process.
// A complimentary pack of 100,000 units, created the real way: catalogue → version → two-person publish → two-person grant.
const addOn = (await addOns.createAddOn({ key: `perf.pack_${Math.random().toString(36).slice(2, 6)}`, name: 'Perf pack', family: 'engagement', partnerTypes: ['trainer'], actor: staff.cfg })).addOn;
const addOnVersion = (await addOns.saveDraft({ addOnId: addOn.id, body: { kind: 'consumption_pack', grants: { meters: { [meters[1].key]: 100_000 } }, mergeMethod: 'none', billingModel: 'complimentary', durationDays: 30, maxQuantity: 3 }, actor: staff.cfg })).version;
await approved('addon_version_publish', { versionId: addOnVersion.id });
await approved('addon_grant', { subjectType: 'trainer', subjectId: subjects[1], addOnVersionId: addOnVersion.id, source: 'complimentary', quantity: 1, endsAt: new Date(Date.now() + 10 * 86_400_000).toISOString(), agreementRef: 'Perf' });
const pack = await db('PartnerUsagePack').where({ billingAccountId: accounts[1].id }).first();
if (!pack) throw new Error('perf: pack not created');
{
  let offset = 0; const run = `res_${Date.now()}`;
  const tasks = split(2000, procs).map((count) => { const t = { mode: 'reserve', run, count, offset, width, accountId: accounts[1].id, meterKey: meters[1].key }; offset += count; return t; });
  const r = await scenario('reservations_2000', tasks);
  const pk = await db('PartnerUsagePack').where({ id: pack.id }).first();
  r.pack = { consumedQty: Number(pk.consumedQty), reservedQty: Number(pk.reservedQty), expectConsumed: 1000 };
  results.scenarios.push(r);
}
// Reconciliation and cost estimation over everything recorded.
{
  let t = performance.now(); const rec = await usage.reconcile({}); results.reconciliation = { seconds: Math.round(performance.now() - t) / 1000, found: rec.found ?? rec };
  t = performance.now(); const est = await costs.estimateCosts({ from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date(Date.now() + 60_000).toISOString() }); results.costEstimates = { seconds: Math.round(performance.now() - t) / 1000, created: est.created, skippedNoRate: est.skippedNoRate };
}
// Simultaneous period closure: every account's period closed from every process at once (each close is idempotent).
{
  const periodIds = (await db('PartnerUsagePeriod').whereIn('billingAccountId', accounts.map(a => a.id)).where({ status: 'open' }).pluck('id'));
  const r = await scenario(`close_${periodIds.length}_periods_x${procs}`, Array.from({ length: procs }, () => ({ mode: 'close', periodIds, width: Math.min(width, 4) })));
  const charges = await db('PartnerCharge').whereIn('billingAccountId', accounts.map(a => a.id)).where({ sourceType: 'usage' }).select('billingAccountId', 'sourceKey');
  r.usageCharges = charges.length; r.duplicateCharges = charges.length - new Set(charges.map(c => c.sourceKey)).size;
  results.scenarios.push(r);
}
// Outbox: capture on, N messages written by a gym, drained by every process at once.
{
  const gymId = uid('gym');
  await db('Gym').insert({ id: gymId, name: `PERF gym ${gymId.slice(-4)}`, tier: 'standard', location: 'Dar es Salaam', updatedAt: new Date() });
  await user('gym_operator', { gymId, gymIds: [gymId] });
  const member = await user('member');
  await usage.syncCaptureSwitch();
  const N = Number(args.outbox || 5000);
  const rows = Array.from({ length: N }, (_, i) => ({ id: `perfmsg_${Date.now()}_${i}`, senderType: 'gym', gymId, memberId: member, channel: 'sms', category: 'marketing', status: 'sent', sentAt: new Date(), updatedAt: new Date(), body: 'x'.repeat(i % 3 ? 120 : 200) }));
  let t = performance.now();
  for (let i = 0; i < rows.length; i += 500) await db('CommunicationMessage').insert(rows.slice(i, i + 500));
  const insertSeconds = Math.round(performance.now() - t) / 1000;
  const backlog = Number((await db('PartnerUsageOutbox').whereNull('doneAt').count({ c: '*' }).first()).c);
  const r = await scenario(`outbox_drain_${N}`, Array.from({ length: procs }, () => ({ mode: 'drain', limit: 200, width: 1 })));
  r.sourceInsertSeconds = insertSeconds; r.backlogBefore = backlog;
  r.backlogAfter = Number((await db('PartnerUsageOutbox').whereNull('doneAt').count({ c: '*' }).first()).c);
  r.ledgerRows = Number((await db('PartnerUsageEvent').whereIn('sourceEventId', rows.map(x => x.id)).count({ c: '*' }).first()).c);
  r.messagesPerSecond = Math.round((r.ledgerRows / r.wallSeconds) * 10) / 10;
  results.scenarios.push(r);
  process.env.PARTNER_USAGE_ADAPTERS = '';
  await usage.syncCaptureSwitch();
}
results.finishedAt = new Date().toISOString();
if (args.out) fs.writeFileSync(args.out, JSON.stringify(results, null, 2));
console.log('DONE');
await db.destroy();
