// P5b.1 migration paths: seed overage usage on an isolated database while the BL-53 running-total migration is NOT applied
// (the upgrade case: history exists before the table does). Then `--check` compares the backfilled totals with an exact
// recount and with the sum. RUN ONLY ON A THROW-AWAY CI DATABASE named fitflex_ci_perf_* (checked). Not part of npm test.
//   seed:  node scripts/perf/partner-usage-upgrade-seed.mjs --events 300
//   check: node scripts/perf/partner-usage-upgrade-seed.mjs --check
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : '1']] : acc), []));
const dbName = String(process.env.DATABASE_URL_CI || '').split('/').pop();
if (process.env.FITFLEX_USE_CI_DB !== '1' || !/^fitflex_ci_perf_[a-z0-9_]+$/.test(dbName)) { console.error('refused: fitflex_ci_perf_* database only'); process.exit(2); }
for (const f of ['PARTNER_PLANS', 'PARTNER_COMMERCIAL', 'PARTNER_BILLING', 'PARTNER_BILLING_INVOICING', 'PARTNER_USAGE']) process.env[f] = '1';
process.env.KYC_ENFORCEMENT = 'off';
const EVENTS = Number(args.events || 300);

const { ensureInit } = await import('../../functions/index.mjs');
await ensureInit();
const { db } = await import('../../src/infra/knex-store.mjs');
const { partnerBillingService: billing, partnerUsageService: usage, partnerPlanService } = await import('../../src/bootstrap/services.mjs');
const { createPartnerUsageService } = await import('../../src/services/partner-usage-service.mjs');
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

if (args.check) {
  const drift = (await db.raw(`SELECT o.id FROM "PartnerUsageOverageAuthorization" o LEFT JOIN "PartnerUsageOverageUse" u ON u."authorizationId" = o.id,
    LATERAL partner_usage_overage_use_count(o) c WHERE u."authorizationId" IS NULL OR u."usedNetTzs" <> c.used OR u.ratings <> c.n`)).rows;
  const rows = (await db.raw(`SELECT o.id, o."meterId" IS NULL AS account_wide, u."usedNetTzs", u.ratings FROM "PartnerUsageOverageAuthorization" o JOIN "PartnerUsageOverageUse" u ON u."authorizationId" = o.id`)).rows;
  const sql = createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, overageSum: 'sql' });
  const running = createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, overageSum: 'running' });
  let same = 0, compared = 0;
  for (const a of await db('PartnerUsageOverageAuthorization').where({ status: 'active' }).whereNotNull('meterId')) {
    const account = await db('PartnerBillingAccount').where({ id: a.billingAccountId }).first();
    for (const d of [0, 30]) { compared += 1; const [x, y] = await Promise.all([sql, running].map(s => s.internals.overageFor(db, account, a.meterId, new Date(), { discountPercent: d }))); if (JSON.stringify(x) === JSON.stringify(y)) same += 1; }
  }
  console.log(JSON.stringify({ drift: drift.length, totals: rows, capCheckCompared: compared, capCheckIdentical: same }));
  await db.destroy(); process.exit(drift.length || same !== compared ? 1 : 0);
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
const in30 = new Date(Date.now() + 30 * 86_400_000).toISOString();
await approved('usage_overage_authorize', { billingAccountId: account.id, meterId: m.id, capTzs: 1_000_000_000, expiresAt: in30, partnerReference: 'Upgrade letter meter', includesTax: false }, true);
await approved('usage_overage_authorize', { billingAccountId: account.id, capTzs: 900_000_000, startsAt: new Date(Date.now() - 86_400_000).toISOString(), expiresAt: in30, partnerReference: 'Upgrade letter account' }, true);
const sqlMode = createPartnerUsageService({ db, plans: partnerPlanService, billing, registerKinds: false, overageSum: 'sql' });
for (let i = 0; i < EVENTS; i += 1) await db.transaction(trx => sqlMode.recordEvent(trx, { meterKey: key, sourceSystem: 'perf', sourceEventId: `upg-${i}`, subjectType: 'trainer', subjectId: subject, quantity: 1 + (i % 3), actor: 'perf' }));
const live = await db('PartnerUsageRating').where({ billingAccountId: account.id }).whereNot('status', 'void').count({ c: '*' }).first();
console.log(JSON.stringify({ seeded: EVENTS, liveRatings: Number(live.c), account: account.id }));
await db.destroy();
