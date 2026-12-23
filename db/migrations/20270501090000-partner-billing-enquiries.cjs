// Partner monetisation · P6f: billing enquiries (docs/partner-centre-api.md §6). Owner instruction P6 3 of 4 §9 (23 Dec 2026).
//
// A partner (the billing-account owner) asks FitFlex about a payment, an invoice, usage, a missing benefit, credit or a plan
// change. FitFlex staff (`partner_billing`) reply and close it. An enquiry has NO financial effect: it changes no invoice,
// payment, credit, case, subscription or add-on; finance acts through the existing two-person requests. Partners never see
// internal case details or staff identities. Every row is a TEST row (isTest = true) while partner billing is not live.
const CATEGORIES = ['unrecognised_payment', 'payment_not_confirmed', 'invoice_discrepancy', 'usage_dispute', 'missing_benefit', 'account_credit', 'subscription_change', 'cancellation'];
const RELATED = ['invoice', 'payment_attempt', 'payment_notice', 'addon', 'subscription', 'usage_event'];
const list = xs => xs.map(x => `'${x}'`).join(',');

exports.up = async function up(knex) {
  await knex.schema.createTable('PartnerBillingEnquiry', (t) => {
    t.text('id').primary();
    t.text('reference').notNullable().unique(); // shown to the partner, e.g. ENQ-7K3M9Q
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('category').notNullable();
    t.text('relatedType');
    t.text('relatedId');
    t.text('status').notNullable().defaultTo('open'); // open | answered | closed
    t.text('createdBy').notNullable();
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('closedAt', { useTz: true });
    t.text('closedBy');
    t.boolean('isTest').notNullable().defaultTo(true);
    t.index(['billingAccountId', 'createdAt']);
    t.index(['status', 'createdAt']);
  });
  await knex.raw(`ALTER TABLE "PartnerBillingEnquiry" ADD CONSTRAINT partner_billing_enquiry_ck CHECK (
    category IN (${list(CATEGORIES)}) AND status IN ('open','answered','closed') AND "isTest" = true
    AND ("relatedType" IS NULL OR "relatedType" IN (${list(RELATED)})) AND (("relatedType" IS NULL) = ("relatedId" IS NULL))
    AND ((status = 'closed') = ("closedAt" IS NOT NULL)))`);
  await knex.schema.createTable('PartnerBillingEnquiryMessage', (t) => {
    t.text('id').primary();
    t.text('enquiryId').notNullable().references('id').inTable('PartnerBillingEnquiry').onDelete('RESTRICT');
    t.text('authorRole').notNullable(); // partner | fitflex
    t.text('authorId').notNullable();
    t.text('body').notNullable();
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['enquiryId', 'createdAt']);
  });
  await knex.raw(`ALTER TABLE "PartnerBillingEnquiryMessage" ADD CONSTRAINT partner_billing_enquiry_message_ck CHECK (
    "authorRole" IN ('partner','fitflex') AND char_length(body) BETWEEN 1 AND 2000)`);
};

exports.down = async function down(knex) {
  // Never drop rows that exist: an enquiry is part of a partner's record.
  const has = await knex.schema.hasTable('PartnerBillingEnquiry');
  if (has) {
    const { rows: [{ c }] } = await knex.raw('SELECT count(*)::int AS c FROM "PartnerBillingEnquiry"');
    if (c > 0) throw new Error('PartnerBillingEnquiry has rows: refusing to roll back');
  }
  await knex.schema.dropTableIfExists('PartnerBillingEnquiryMessage');
  await knex.schema.dropTableIfExists('PartnerBillingEnquiry');
};
