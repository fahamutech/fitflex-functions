// P5b BL-53 investigation: does one busy account's per-event cost grow as its month fills?
//
// RUN ONLY ON AN ISOLATED, THROW-AWAY CI DATABASE whose name starts with fitflex_ci_perf_ (checked below). Creates its own
// TEST fixtures; never touches a provider. Not part of `npm test`.
//   DATABASE_URL_CI=postgres://.../fitflex_ci_perf_x FITFLEX_USE_CI_DB=1 node scripts/perf/partner-usage-hot-account.mjs --events 3000 --bucket 500 [--index]
// --index adds (inside this throw-away database only) the candidate index on PartnerUsageRating("billingAccountId"), to
// compare. Prints median / p95 latency per bucket of events and the plan of the overage query at the end.
import { performance } from 'node:perf_hooks';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : '1']] : acc), []));
const dbName = String(process.env.DATABASE_URL_CI || '').split('/').pop();
if (process.env.FITFLEX_USE_CI_DB !== '1' || !/^fitflex_ci_perf_[a-z0-9_]+$/.test(dbName)) { console.error('refused: fitflex_ci_perf_* database only'); process.exit(2); }
for (const f of ['PARTNER_PLANS', 'PARTNER_COMMERCIAL', 'PARTNER_BILLING', 'PARTNER_BILLING_INVOICING', 'PARTNER_USAGE']) process.env[f] = '1';
process.env.KYC_ENFORCEMENT = 'off';
const EVENTS = Number(args.events || 3000); const BUCKET = Number(args.bucket || 500);

const { ensureInit } = await import('../../functions/index.mjs');
await ensureInit();
const { db } = await import('../../src/infra/knex-store.mjs');
const { partnerBillingService: billing, partnerUsageService: usage } = await import('../../src/bootstrap/services.mjs');
const { PROPOSED_TEST_POLICY } = await import('../../src/shared/partner-billing.mjs');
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
if (args.index) await db.raw('CREATE INDEX IF NOT EXISTS perf_rating_account ON "PartnerUsageRating" ("billingAccountId")');
const key = `perf.hot_${Math.random().toString(36).slice(2, 6)}`;
const m = (await usage.createMeter({ key, name: 'Perf hot meter', partnerTypes: ['trainer'], unit: 'unit', sourceSystem: 'perf', sourceEventType: 'unit_used', actor: staff.cfg })).meter;
const v = (await usage.saveMeterDraft({ meterId: m.id, body: { implementationStatus: 'implemented', billable: true, quantityPrecision: 0, completionRule: 'completed', reconciliationPolicy: 'internal_record' }, actor: staff.cfg })).version;
await approved('usage_meter_version_publish', { versionId: v.id, effectiveFrom: new Date(Date.now() - 3_600_000).toISOString() });
await approved('usage_rate_set', { meterId: m.id, unitPriceTzs: 25 });
// A small allowance on the free default plan so that almost every event is authorised overage (the growing path).
const freeVersion = await db('PartnerPlanVersion as v').join('PartnerPlan as p', 'p.id', 'v.planId').where({ 'p.partnerType': 'trainer', 'p.isDefault': true, 'v.status': 'approved' }).orderBy('v.version', 'desc').first('v.id');
await approved('usage_allowance_set', { meterId: m.id, sourceType: 'plan_version', sourceId: freeVersion.id, quantity: 10, period: 'usage_period' });
const subject = await user('trainer');
const account = await db.transaction(trx => billing.internals.ensureAccount(trx, 'trainer', subject, 'perf'));
await approved('usage_overage_authorize', { billingAccountId: account.id, capTzs: 1_000_000_000, expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(), partnerReference: 'Perf letter', includesTax: false }, true);

const lat = [];
for (let i = 0; i < EVENTS; i += 1) {
  const t = performance.now();
  await db.transaction(trx => usage.recordEvent(trx, { meterKey: key, sourceSystem: 'perf', sourceEventId: `hot-${i}`, subjectType: 'trainer', subjectId: subject, quantity: 1, actor: 'perf' }));
  lat.push(performance.now() - t);
}
const q = (xs, p) => { const a = [...xs].sort((x, y) => x - y); return Math.round(a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))] * 10) / 10; };
const buckets = [];
for (let i = 0; i < lat.length; i += BUCKET) { const b = lat.slice(i, i + BUCKET); buckets.push({ events: `${i + 1}-${i + b.length}`, medianMs: q(b, 50), p95Ms: q(b, 95) }); }
const plan = (await db.raw(`EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) SELECT r."amountTzs", r."discountPercent" FROM "PartnerUsageRating" r JOIN "PartnerUsageAllocation" a ON a.id = r."allocationId" WHERE a.funding = 'overage' AND r."billingAccountId" = ? AND r.status <> 'void'`, [account.id])).rows.map(r => r['QUERY PLAN']);
const funding = (await db('PartnerUsageAllocation').where({ billingAccountId: account.id }).select('funding').count({ c: '*' }).groupBy('funding')).map(r => `${r.funding}:${r.c}`);
console.log(JSON.stringify({ database: dbName, funding, events: EVENTS, candidateIndex: !!args.index, buckets, overageQueryPlan: plan }, null, 1));
await db.destroy();
