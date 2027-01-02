// Partner monetisation · P7.0 closure §6 (24 Dec 2026): FitFlex's INTERNAL priority for a billing enquiry.
//
// A FitFlex staff member may mark an enquiry as a duplicate charge, a potentially unauthorised charge or a purchase paid but
// not applied (or back to standard). The class sets an internal response target, configured by environment
// (src/shared/partner-enquiry-targets.mjs). It is never shown to the partner and is not a contractual service level.
// Additive only: three nullable columns. Every change is also written to the billing event history.
const CLASSES = ['standard', 'duplicate_charge', 'unauthorised_charge', 'paid_not_applied'];

exports.up = async function up(knex) {
  await knex.schema.alterTable('PartnerBillingEnquiry', (t) => {
    t.text('internalPriority');
    t.text('internalPrioritySetBy');
    t.timestamp('internalPrioritySetAt', { useTz: true });
  });
  await knex.raw(`ALTER TABLE "PartnerBillingEnquiry" ADD CONSTRAINT partner_billing_enquiry_priority_ck CHECK (
    "internalPriority" IS NULL OR "internalPriority" IN (${CLASSES.map(c => `'${c}'`).join(',')}))`);
};

exports.down = async function down(knex) {
  await knex.raw('ALTER TABLE "PartnerBillingEnquiry" DROP CONSTRAINT IF EXISTS partner_billing_enquiry_priority_ck');
  await knex.schema.alterTable('PartnerBillingEnquiry', (t) => {
    t.dropColumn('internalPrioritySetAt');
    t.dropColumn('internalPrioritySetBy');
    t.dropColumn('internalPriority');
  });
};
