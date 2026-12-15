// P5b.1 BL-53: one busy account, before and after the optimisation, at growing history sizes.
//
// RUN ONLY ON AN ISOLATED, THROW-AWAY CI DATABASE whose name starts with fitflex_ci_perf_ (checked below). Creates its own
// TEST fixtures; never touches a provider. Not part of `npm test`.
//   DATABASE_URL_CI=postgres://.../fitflex_ci_perf_x FITFLEX_USE_CI_DB=1 node scripts/perf/partner-usage-bl53-compare.mjs \
//     --checkpoints 1000,10000,100000 --sample 300 --workers 4 --perWorker 50
//
// The account's history is grown once (with the running total). At each checkpoint the SAME data is measured three ways:
//   before   overage summed row by row in the application, without the BL-53 indexes (the P5b behaviour)
//   after    overage summed in the database, with the BL-53 indexes
//   running  the trigger-kept running total (migration 20270307120200), with the indexes
// The running-total triggers are database triggers, so their write cost is paid in all three phases alike.
// Each phase: `sample` sequential events (latency median / p95 / max, throughput), then `workers` concurrent writers on
// the same account (throughput, lock waits sampled from pg_stat_activity), process memory, and the database's
// connections. Before each phase the cap check of both modes is compared for exact equality.
import { performance } from 'node:perf_hooks';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : '1']] : acc), []));
const dbName = String(process.env.DATABASE_URL_CI || '').split('/').pop();
if (process.env.FITFLEX_USE_CI_DB !== '1' || !/^fitflex_ci_perf_[a-z0-9_]+$/.test(dbName)) { console.error('refused: fitflex_ci_perf_* database only'); process.exit(2); }
for (const f of ['PARTNER_PLANS', 'PARTNER_COMMERCIAL', 'PARTNER_BILLING', 'PARTNER_BILLING_INVOICING', 'PARTNER_USAGE']) process.env[f] = '1';
process.env.KYC_ENFORCEMENT = 'off';
const CHECKPOINTS = String(args.checkpoints || '1000,10000,100000').split(',').map(Number);
const SAMPLE = Number(args.sample || 300); const WORKERS = Number(args.workers || 4); const PER_WORKER = Number(args.perWorker || 50);

const { ensureInit } = await import('../../functions/index.mjs');
await ensureInit();
const { db } = await import('../../src/infra/knex-store.mjs');
const { partnerBillingService: billing, partnerUsageService: usage, partnerPlanService } = await import('../../src/bootstrap/services.mjs');
const { createPartnerUsageService } = await import('../../src/services/partner-usage-service.mjs');
const { PROPOSED_TEST_POLICY } = await import('../../src/shared/partner-billing.mjs');
const knexFactory = (await import('knex')).default;
const monitor = knexFactory({ client: 'pg', connection: process.env.DATABASE_URL_CI, pool: { min: 0, max: 1 } });

const uid = p => `${p}_${Math.random().toString(36).slice(2, 12)}`;
const user = async (userType, extra = {}) => { const id = uid(userType.slice(0, 3)); await db('User').insert({ id, userType, displayName: `PERF ${userType}`, accountStatus: 'active', updatedAt: new Date(), ...extra }); return id; };
const staff = { cfg: await user('admin', { portalUser: true }), chk: await user('admin', { portalUser: true }), fin: await user('admin', { portalUser: true }), app: await user('admin', { portalUser: true }) };
async function approved(kind, payload, finance = false) {
  const r = await billing.createRequest({ kind, payload, reason: 'Perf fixture', actor: finance ? staff.fin : staff.cfg });
  if (r.error) throw new Error(`${kind}: ${JSON.stringify(r)}`);
  const d = await billing.decideRequest({ id: r.request.id, decision: 'approve', actor: finance ? staff.app : staff.chk });
  if (d.error) throw new Error(`${kind} decide: ${JSON.stringify(d)}`);
}
if (!(await db('PartnerBillingPolicyVersion').where({ status: 'approved' }).first())) await approved('billing_policy_publish', { rules: PROPOSED_TEST_POLICY });
const key = `perf.bl53_${Math.random().toString(36).slice(2, 6)}`;
const m = (await usage.createMeter({ key, name: 'Perf BL-53 meter', partnerTypes: ['trainer'], unit: 'unit', sourceSystem: 'perf', sourceEventType: 'unit_used', actor: staff.cfg })).meter;
const v = (await usage.saveMeterDraft({ meterId: m.id, body: { implementationStatus: 'implemented', billable: true, quantityPrecision: 0, completionRule: 'completed', reconciliationPolicy: 'internal_record' }, actor: staff.cfg })).version;
await approved('usage_meter_version_publish', { versionId: v.id, effectiveFrom: new Date(Date.now() - 3_600_000).toISOString() });
await approved('usage_rate_set', { meterId: m.id, unitPriceTzs: 25 });
const freeVersion = await db('PartnerPlanVersion as v').join('PartnerPlan as p', 'p.id', 'v.planId').where({ 'p.partnerType': 'trainer', 'p.isDefault': true, 'v.status': 'approved' }).orderBy('v.version', 'desc').first('v.id');
await approved('usage_allowance_set', { meterId: m.id, sourceType: 'plan_version', sourceId: freeVersion.id, quantity: 10, period: 'usage_period' });
const subject = await user('trainer');
const account = await db.transaction(trx => billing.internals.ensureAccount(trx, 'trainer', subject, 'perf'));
await approved('usage_overage_authorize', { billingAccountId: account.id, capTzs: 1_000_000_000, expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(), partnerReference: 'Perf letter', includesTax: false }, true);

const svc = { before: createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, overageSum: 'rows' }), after: createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, overageSum: 'sql' }), running: createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, overageSum: 'running' }) };
const INDEXES = {
  partner_usage_alloc_overage_ix: `CREATE INDEX IF NOT EXISTS partner_usage_alloc_overage_ix ON "PartnerUsageAllocation" ("fundingId", id) WHERE funding = 'overage'`,
  partner_usage_rating_live_acct_ix: `CREATE INDEX IF NOT EXISTS partner_usage_rating_live_acct_ix ON "PartnerUsageRating" ("billingAccountId", "allocationId") INCLUDE ("amountTzs", "discountPercent", "eventId") WHERE status <> 'void'`,
};
const indexes = async (on) => { for (const [name, sql] of Object.entries(INDEXES)) await db.raw(on ? sql : `DROP INDEX IF EXISTS ${name}`); await db.raw('ANALYZE "PartnerUsageRating"; ANALYZE "PartnerUsageAllocation"'); };
let seq = 0;
const one = s => s.recordEvent ? db.transaction(trx => s.recordEvent(trx, { meterKey: key, sourceSystem: 'perf', sourceEventId: `bl53-${seq += 1}`, subjectType: 'trainer', subjectId: subject, quantity: 1, actor: 'perf' })) : null;
const live = async () => Number((await db('PartnerUsageRating').where({ billingAccountId: account.id }).whereNot('status', 'void').count({ c: '*' }).first()).c);
const q = (xs, p) => { const a = [...xs].sort((x, y) => x - y); return Math.round(a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))] * 100) / 100; };

/** Sample the database while `work` runs: connections to this database and backends waiting on a lock. */
async function sampled(work) {
  const s = { maxConnections: 0, samples: 0, lockWaitSamples: 0, maxLockWaiters: 0 };
  let done = false;
  const loop = (async () => {
    while (!done) {
      const r = (await monitor.raw(`SELECT count(*)::int AS c, count(*) FILTER (WHERE wait_event_type = 'Lock')::int AS w FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`)).rows[0];
      s.samples += 1; s.maxConnections = Math.max(s.maxConnections, r.c); if (r.w > 0) s.lockWaitSamples += 1; s.maxLockWaiters = Math.max(s.maxLockWaiters, r.w);
      await new Promise(res => setTimeout(res, 20));
    }
  })();
  const mem0 = process.memoryUsage(); let peakHeap = mem0.heapUsed;
  const memTimer = setInterval(() => { peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed); }, 25);
  const t = performance.now();
  try { await work(); } finally { done = true; clearInterval(memTimer); await loop; }
  const mem1 = process.memoryUsage();
  return { ms: performance.now() - t, ...s, rssDeltaMb: Math.round((mem1.rss - mem0.rss) / 1e5) / 10, peakHeapMb: Math.round(peakHeap / 1e5) / 10 };
}

async function phase(name) {
  await indexes(name !== 'before');
  const s = svc[name];
  const lat = [];
  const seqRun = await sampled(async () => { for (let i = 0; i < SAMPLE; i += 1) { const t = performance.now(); await one(s); lat.push(performance.now() - t); } });
  const conc = await sampled(() => Promise.all(Array.from({ length: WORKERS }, async () => { for (let i = 0; i < PER_WORKER; i += 1) await one(s); })));
  const plan = (await db.raw(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT coalesce(sum(r."amountTzs" - floor((r."amountTzs" * r."discountPercent")::numeric / 100 + 0.5)), 0) FROM "PartnerUsageRating" r JOIN "PartnerUsageAllocation" a ON a.id = r."allocationId" WHERE a.funding = 'overage' AND r."billingAccountId" = ? AND r.status <> 'void'`, [account.id])).rows[0]['QUERY PLAN'][0];
  return {
    sequential: { events: SAMPLE, medianMs: q(lat, 50), p95Ms: q(lat, 95), maxMs: q(lat, 100), eventsPerSecond: Math.round((SAMPLE / seqRun.ms) * 10000) / 10, maxConnections: seqRun.maxConnections, rssDeltaMb: seqRun.rssDeltaMb, peakHeapMb: seqRun.peakHeapMb },
    concurrent: { workers: WORKERS, events: WORKERS * PER_WORKER, eventsPerSecond: Math.round(((WORKERS * PER_WORKER) / conc.ms) * 10000) / 10, maxConnections: conc.maxConnections, lockWaitShare: Math.round((conc.lockWaitSamples / Math.max(1, conc.samples)) * 1000) / 1000, maxLockWaiters: conc.maxLockWaiters, peakHeapMb: conc.peakHeapMb },
    sumQuery: { planningMs: plan['Planning Time'], executionMs: plan['Execution Time'], topNode: plan.Plan['Node Type'], sharedHitBlocks: plan.Plan['Shared Hit Blocks'] ?? null },
  };
}

const results = [];
await indexes(true);
for (const target of CHECKPOINTS) {
  const t = performance.now();
  while ((await live()) < target) { const chunk = Math.min(500, target - (await live())); for (let i = 0; i < chunk; i += 1) await one(svc.running); }
  const fillMs = performance.now() - t;
  const fresh = await db('PartnerBillingAccount').where({ id: account.id }).first();
  const at = new Date();
  const same = [];
  for (const discountPercent of [0, 30, 100]) {
    const [x, y, z] = await Promise.all([svc.before, svc.after, svc.running].map(s => s.internals.overageFor(db, fresh, m.id, at, { discountPercent })));
    same.push(JSON.stringify(x) === JSON.stringify(y) && JSON.stringify(x) === JSON.stringify(z));
  }
  const historyAtStart = await live();
  const before = await phase('before');
  const after = await phase('after');
  const running = await phase('running');
  const drift = (await db.raw(`SELECT count(*)::int AS c FROM "PartnerUsageOverageAuthorization" o JOIN "PartnerUsageOverageUse" u ON u."authorizationId" = o.id,
    LATERAL partner_usage_overage_use_count(o) c WHERE o."billingAccountId" = ? AND (u."usedNetTzs" <> c.used OR u.ratings <> c.n)`, [account.id])).rows[0].c;
  results.push({ checkpoint: target, historyAtStart, fillSeconds: Math.round(fillMs / 100) / 10, capCheckIdentical: same.every(Boolean), runningTotalDrift: drift, before, after, running });
  console.error(`[bl53] checkpoint ${target}: before ${before.sequential.medianMs} ms, after ${after.sequential.medianMs} ms, running ${running.sequential.medianMs} ms (identical ${same.every(Boolean)}, drift ${drift})`);
}
const funding = (await db('PartnerUsageAllocation').where({ billingAccountId: account.id }).select('funding').count({ c: '*' }).groupBy('funding')).map(r => `${r.funding}:${r.c}`);
console.log(JSON.stringify({ database: dbName, node: process.version, postgres: (await db.raw('SHOW server_version')).rows[0].server_version, funding, sample: SAMPLE, workers: WORKERS, perWorker: PER_WORKER, results }, null, 1));
await monitor.destroy();
await db.destroy();
