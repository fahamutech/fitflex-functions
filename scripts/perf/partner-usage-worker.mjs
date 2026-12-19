// P5a load test worker: one OS process = one application instance with its own connection pool (max 10).
// Started only by scripts/perf/partner-usage-load.mjs, which checks the database first. Never run against a real database.
import { performance } from 'node:perf_hooks';

const task = JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8'));
if (process.env.FITFLEX_USE_CI_DB !== '1' || !/^fitflex_ci_perf_[a-z0-9_]+$/.test(String(process.env.DATABASE_URL_CI || '').split('/').pop())) {
  console.error('refused: perf workers run only on a fitflex_ci_perf_* database'); process.exit(2);
}
const { ensureInit } = await import('../../functions/index.mjs');
await ensureInit();
const { db } = await import('../../src/infra/knex-store.mjs');
const { partnerUsageService: usage, partnerPlanService, partnerBillingService: billing } = await import('../../src/bootstrap/services.mjs');
const { createPartnerUsageService } = await import('../../src/services/partner-usage-service.mjs');

let rssPeak = 0;
const mem = setInterval(() => { rssPeak = Math.max(rssPeak, process.memoryUsage().rss); }, 100);
const lat = [];
let errors = 0; const errorCodes = {};
async function pool(n, width, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: width }, async () => {
    while (next < n) {
      const i = next++;
      const t = performance.now();
      try { await fn(i); } catch (err) { errors += 1; const c = err?.code || err?.name || 'error'; errorCodes[c] = (errorCodes[c] || 0) + 1; }
      lat.push(performance.now() - t);
    }
  }));
}

const t0 = performance.now();
if (task.mode === 'record') {
  await pool(task.count, task.width, i => {
    const k = task.offset + i;
    const subject = task.subjects[k % task.subjects.length];
    const meterKey = task.meterKeys[Math.floor(k / task.subjects.length) % task.meterKeys.length];
    return db.transaction(trx => usage.recordEvent(trx, { meterKey, sourceSystem: 'perf', sourceEventId: `${task.run}-${k}`, subjectType: 'trainer', subjectId: subject, quantity: 1, actor: 'perf' }));
  });
} else if (task.mode === 'close') {
  const later = createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, now: () => new Date(Date.now() + 40 * 86_400_000) });
  await pool(task.periodIds.length, task.width, async (i) => { const r = await later.closePeriod({ periodId: task.periodIds[i], actor: 'perf' }); if (r?.error) throw Object.assign(new Error(r.error), { code: r.error }); });
} else if (task.mode === 'reserve') {
  await pool(task.count, task.width, async (i) => {
    const key = `${task.run}_r_${task.offset + i}`;
    const r = await usage.reserve({ billingAccountId: task.accountId, meterKey: task.meterKey, quantity: 1, reservationKey: key, actor: 'perf' });
    if (r?.error) throw Object.assign(new Error(r.error), { code: r.error });
    if ((task.offset + i) % 2 === 0) await usage.confirmReservation({ reservationKey: key, sourceEventId: `${key}_ev`, actor: 'perf' });
    else await usage.releaseReservation({ reservationKey: key, actor: 'perf' });
  });
} else if (task.mode === 'drain') {
  let rounds = 0;
  while (rounds < 1000) {
    const t = performance.now();
    const r = await usage.drainOutbox({ limit: task.limit, worker: `perf_${process.pid}` });
    lat.push(performance.now() - t);
    rounds += 1;
    if (!r.claimed) break;
  }
}
const wallMs = performance.now() - t0;
clearInterval(mem);
await db.destroy();
process.stdout.write(`RESULT ${JSON.stringify({ pid: process.pid, wallMs, done: lat.length, errors, errorCodes, rssPeakMb: Math.round(rssPeak / 1048576), latencies: lat })}\n`);
