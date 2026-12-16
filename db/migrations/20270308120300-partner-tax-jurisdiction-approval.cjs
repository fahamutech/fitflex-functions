// P5c entry gate · review R-10: a partner's tax jurisdiction changes only by maker-checker, with a reason and an effective
// date, and never re-prices an issued invoice (issued invoices already keep a frozen tax snapshot).
//
// PartnerTaxJurisdictionAssignment: append-only history of which jurisdiction applies from when.
//   source 'initial'  the first assignment on an account with no issued invoice (one person, as before: set-up)
//          'approved' a change approved by a second person (request kind tax_jurisdiction_change)
//   approvedBy <> requestedBy whenever source = 'approved'.
// Invoices are priced with the assignment in force at the invoice date; an account with no history keeps using its
// current column value (no back-fill is needed and no existing account changes).
// Tax policy itself stays subject to accountant / counsel review: nothing here decides a rate.
//
// down: refused while any assignment or tax_jurisdiction_change request exists; otherwise drops the table and the kind.
const NEW_KINDS = ['tax_jurisdiction_change'];

exports.up = async function up(knex) {
  await knex.schema.createTable('PartnerTaxJurisdictionAssignment', (t) => {
    t.text('id').primary();
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount');
    t.text('jurisdiction');
    t.text('previousJurisdiction');
    t.timestamp('effectiveFrom', { useTz: true }).notNullable();
    t.text('source').notNullable();
    t.text('reason');
    t.text('requestId');
    t.text('requestedBy').notNullable();
    t.text('approvedBy');
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.boolean('isTest').notNullable().defaultTo(true);
    t.index(['billingAccountId', 'effectiveFrom']);
  });
  await knex.raw(`
    ALTER TABLE "PartnerTaxJurisdictionAssignment" ADD CONSTRAINT partner_tax_assignment_ck CHECK (
      "isTest" = true AND source IN ('initial', 'approved')
      AND (source <> 'approved' OR ("approvedBy" IS NOT NULL AND "requestId" IS NOT NULL AND "approvedBy" <> "requestedBy" AND length(btrim(coalesce(reason, ''))) >= 5))
    )`);
  await knex.raw('CREATE TRIGGER partner_tax_assignment_ao BEFORE UPDATE OR DELETE ON "PartnerTaxJurisdictionAssignment" FOR EACH ROW EXECUTE FUNCTION partner_billing_append_only()');
  const def = (await knex.raw(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'partner_fin_request_kind_ck'`)).rows[0].d;
  const kinds = [...def.matchAll(/'([a-z_0-9]+)'::text/g)].map(m => m[1]);
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${[...kinds, ...NEW_KINDS.filter(k => !kinds.includes(k))].map(k => `'${k}'`).join(', ')}))`);
};

exports.down = async function down(knex) {
  const used = Number((await knex('PartnerFinancialRequest').whereIn('kind', NEW_KINDS).count({ c: '*' }).first())?.c);
  const rows = Number((await knex('PartnerTaxJurisdictionAssignment').count({ c: '*' }).first())?.c);
  if (used > 0 || rows > 0) throw new Error(`Rollback refused: ${rows} jurisdiction assignment(s) and ${used} tax_jurisdiction_change request(s) exist. Export them first, or keep the migration.`);
  const def = (await knex.raw(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'partner_fin_request_kind_ck'`)).rows[0].d;
  const kinds = [...def.matchAll(/'([a-z_0-9]+)'::text/g)].map(m => m[1]).filter(k => !NEW_KINDS.includes(k));
  await knex.raw('ALTER TABLE "PartnerFinancialRequest" DROP CONSTRAINT partner_fin_request_kind_ck');
  await knex.raw(`ALTER TABLE "PartnerFinancialRequest" ADD CONSTRAINT partner_fin_request_kind_ck CHECK (kind IN (${kinds.map(k => `'${k}'`).join(', ')}))`);
  await knex.schema.dropTableIfExists('PartnerTaxJurisdictionAssignment');
};
