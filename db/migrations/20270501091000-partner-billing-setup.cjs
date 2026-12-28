// Partner monetisation · P6.1 §6: billing-account setup (docs/partner-centre-api.md §8).
// Owner instruction "P6 Conditional Acceptance, P6.1 Closure and UAT Authorization" (23 Dec 2026).
//
// A partner (the billing-account owner) gives the business billing details finance needs: legal name, trading name,
// TIN and VRN if registered, address, region, and which approved tax configuration they believe applies (or "not sure").
// Finance reviews it: approve, or ask for a correction. Approval changes NO tax setting by itself: a requested
// jurisdiction is filed as the existing two-person `tax_jurisdiction_change` request, so the first-jurisdiction and
// later-change controls stay exactly as they are. Nothing is inferred from location. Every row is TEST data (isTest).
exports.up = async function up(knex) {
  await knex.schema.createTable('PartnerBillingSetup', (t) => {
    t.text('id').primary();
    t.text('reference').notNullable().unique(); // shown to the partner, e.g. SET-7K3M9Q
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('status').notNullable().defaultTo('submitted'); // submitted | correction_required | approved | superseded
    t.text('legalName').notNullable();
    t.text('tradingName');
    t.text('tin');
    t.text('vrn');
    t.text('addressLine').notNullable();
    t.text('region').notNullable();
    t.text('country').notNullable().defaultTo('TZ');
    t.text('requestedJurisdiction'); // one of the approved tax configurations, or null for "not sure"
    t.text('submittedBy').notNullable();
    t.timestamp('submittedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.text('reviewedBy');
    t.timestamp('reviewedAt', { useTz: true });
    t.text('correctionReason'); // written for the partner to read
    t.text('jurisdictionRequestId'); // the two-person tax_jurisdiction_change request filed on approval, if any
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.boolean('isTest').notNullable().defaultTo(true);
    t.index(['billingAccountId', 'createdAt']);
    t.index(['status', 'submittedAt']);
  });
  await knex.raw(`ALTER TABLE "PartnerBillingSetup" ADD CONSTRAINT partner_billing_setup_ck CHECK (
    status IN ('submitted','correction_required','approved','superseded') AND "isTest" = true AND country = 'TZ'
    AND char_length("legalName") BETWEEN 2 AND 200 AND char_length("addressLine") BETWEEN 3 AND 300 AND char_length(region) BETWEEN 2 AND 80
    AND (tin IS NULL OR tin ~ '^[0-9]{9}$') AND (vrn IS NULL OR char_length(vrn) BETWEEN 5 AND 20)
    -- A superseded row keeps whatever review history it had (security re-review M-2).
    AND (status = 'superseded' OR ((status = 'correction_required') = ("correctionReason" IS NOT NULL)))
    AND (status = 'superseded' OR ((status IN ('correction_required','approved')) = ("reviewedAt" IS NOT NULL))))`);
  // One live submission per account: under review or waiting for a correction.
  await knex.raw(`CREATE UNIQUE INDEX partner_billing_setup_one_open ON "PartnerBillingSetup" ("billingAccountId") WHERE status IN ('submitted','correction_required')`);
};

exports.down = async function down(knex) {
  // Never drop rows that exist: a setup submission is part of a partner's record.
  if (await knex.schema.hasTable('PartnerBillingSetup')) {
    const { rows: [{ c }] } = await knex.raw('SELECT count(*)::int AS c FROM "PartnerBillingSetup"');
    if (c > 0) throw new Error('PartnerBillingSetup has rows: refusing to roll back');
  }
  await knex.schema.dropTableIfExists('PartnerBillingSetup');
};
