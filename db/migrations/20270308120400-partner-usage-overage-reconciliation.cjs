// P5c entry gate · BL-53 follow-up: reconciliation of the running overage total, mismatch alerts and controlled repair.
//
// The running total (PartnerUsageOverageUse, migration 20270307120200) stays; the account lock stays.
// PartnerUsageOverageUseAlert: one OPEN alert per authorisation at most, written by the read-only reconciliation when the
// running total (or its rating count) differs from an exact recount taken in the same snapshot, or the row is missing.
// While an alert is open the cap check ignores the running total and uses the exact sum (fail-safe: a drifted, lower
// total can never let more overage through). Only a two-person repair (request kind usage_overage_use_repair) closes it.
//
// down: refused while an alert or a repair request exists; otherwise drops the table and the kind.
const NEW_KINDS = ['usage_overage_use_repair'];

exports.up = async function up(knex) {
  await knex.schema.createTable('PartnerUsageOverageUseAlert', (t) => {
    t.text('id').primary();
    t.text('authorizationId').notNullable().references('id').inTable('PartnerUsageOverageAuthorization').onDelete('CASCADE');
    t.text('billingAccountId').notNullable();
    t.bigInteger('runningNetTzs');
    t.integer('runningRatings');
    t.bigInteger('exactNetTzs').notNullable();
    t.integer('exactRatings').notNullable();
    t.text('status').notNullable();
    t.timestamp('detectedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.text('detectedBy').notNullable();
    t.timestamp('closedAt', { useTz: true });
    t.text('closedBy');
    t.text('repairRequestId');
    t.boolean('isTest').notNullable().defaultTo(true);
  });
  await knex.raw(`
    ALTER TABLE "PartnerUsageOverageUseAlert" ADD CONSTRAINT partner_overage_alert_ck CHECK (
      "isTest" = true AND status IN ('open', 'repaired')
      AND ((status = 'open' AND "closedAt" IS NULL AND "repairRequestId" IS NULL)
        OR (status = 'repaired' AND "closedAt" IS NOT NULL AND "closedBy" IS NOT NULL AND "repairRequestId" IS NOT NULL))
    )`);
  await knex.raw(`CREATE UNIQUE INDEX partner_overage_alert_open_uq ON "PartnerUsageOverageUseAlert" ("authorizationId") WHERE status = 'open'`);
  const def = (await knex.raw(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'partner_fin_request_kind_ck'`)).rows[0].d;
  const kinds = [...def.matchAll(/'([a-z_0-9]+)'::text/g)].map(m => m[1]);
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${[...kinds, ...NEW_KINDS.filter(k => !kinds.includes(k))].map(k => `'${k}'`).join(', ')}))`);
};

exports.down = async function down(knex) {
  const used = Number((await knex('PartnerFinancialRequest').whereIn('kind', NEW_KINDS).count({ c: '*' }).first())?.c);
  const rows = Number((await knex('PartnerUsageOverageUseAlert').count({ c: '*' }).first())?.c);
  if (used > 0 || rows > 0) throw new Error(`Rollback refused: ${rows} overage alert(s) and ${used} repair request(s) exist. Export them first, or keep the migration.`);
  const def = (await knex.raw(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'partner_fin_request_kind_ck'`)).rows[0].d;
  const kinds = [...def.matchAll(/'([a-z_0-9]+)'::text/g)].map(m => m[1]).filter(k => !NEW_KINDS.includes(k));
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${kinds.map(k => `'${k}'`).join(', ')}))`);
  await knex.schema.dropTableIfExists('PartnerUsageOverageUseAlert');
};
