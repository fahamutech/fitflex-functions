// P5b.1 BL-53: which statements of one usage event grow with the account's history?
//
// RUN ONLY ON AN ISOLATED, THROW-AWAY CI DATABASE whose name starts with fitflex_ci_perf_ (checked below), after
// partner-usage-bl53-compare.mjs has filled it. Records `--events` more events on the busiest test account and prints the
// time spent per statement shape (literals stripped), slowest first. Not part of `npm test`.
//   DATABASE_URL_CI=postgres://.../fitflex_ci_perf_x FITFLEX_USE_CI_DB=1 node scripts/perf/partner-usage-bl53-profile.mjs --events 200
import { performance } from 'node:perf_hooks';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : '1']] : acc), []));
const dbName = String(process.env.DATABASE_URL_CI || '').split('/').pop();
if (process.env.FITFLEX_USE_CI_DB !== '1' || !/^fitflex_ci_perf_[a-z0-9_]+$/.test(dbName)) { console.error('refused: fitflex_ci_perf_* database only'); process.exit(2); }
for (const f of ['PARTNER_PLANS', 'PARTNER_COMMERCIAL', 'PARTNER_BILLING', 'PARTNER_BILLING_INVOICING', 'PARTNER_USAGE']) process.env[f] = '1';
process.env.KYC_ENFORCEMENT = 'off';
const EVENTS = Number(args.events || 200);

const { ensureInit } = await import('../../functions/index.mjs');
await ensureInit();
const { db } = await import('../../src/infra/knex-store.mjs');
const { partnerUsageService: usage } = await import('../../src/bootstrap/services.mjs');

const hot = await db('PartnerUsageEvent as e').join('PartnerUsageMeter as m', 'm.id', 'e.meterId').join('PartnerBillingAccount as a', 'a.id', 'e.billingAccountId')
  .where('m.key', 'like', 'perf.%').groupBy('m.key', 'a.subjectType', 'a.subjectId').select('m.key', 'a.subjectType', 'a.subjectId').count({ c: '*' }).orderBy('c', 'desc').first();
if (!hot) { console.error('no perf account found: run partner-usage-bl53-compare.mjs first'); process.exit(2); }

const started = new Map(); const by = new Map();
const shape = sql => sql.replace(/\$\d+/g, '?').replace(/'[^']*'/g, "'…'").replace(/\s+/g, ' ').slice(0, 220);
db.on('query', q => started.set(q.__knexQueryUid, performance.now()));
db.on('query-response', (_r, q) => {
  const t = started.get(q.__knexQueryUid); if (t == null) return; started.delete(q.__knexQueryUid);
  const k = shape(q.sql); const x = by.get(k) || { calls: 0, ms: 0, maxMs: 0 }; const d = performance.now() - t;
  x.calls += 1; x.ms += d; x.maxMs = Math.max(x.maxMs, d); by.set(k, x);
});
let total = 0;
for (let i = 0; i < EVENTS; i += 1) {
  const t = performance.now();
  await db.transaction(trx => usage.recordEvent(trx, { meterKey: hot.key, sourceSystem: 'perf', sourceEventId: `prof-${Date.now()}-${i}`, subjectType: hot.subjectType, subjectId: hot.subjectId, quantity: 1, actor: 'perf' }));
  total += performance.now() - t;
}
const rows = [...by.entries()].map(([sql, x]) => ({ msPerEvent: Math.round((x.ms / EVENTS) * 1000) / 1000, callsPerEvent: Math.round((x.calls / EVENTS) * 100) / 100, maxMs: Math.round(x.maxMs * 100) / 100, sql }))
  .sort((a, b) => b.msPerEvent - a.msPerEvent).slice(0, Number(args.top || 12));
console.log(JSON.stringify({ database: dbName, history: Number(hot.c), events: EVENTS, meanMsPerEvent: Math.round((total / EVENTS) * 100) / 100, top: rows }, null, 1));
await db.destroy();
