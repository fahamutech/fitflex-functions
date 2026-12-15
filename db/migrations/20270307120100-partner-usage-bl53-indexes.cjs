// Partner monetisation · P5b.1 BL-53 (owner instruction P5b.1 §7): the overage cap check sums a busy account's live
// overage ratings on every event. These two partial indexes let the database find exactly those rows (the sum itself
// moved into SQL in partner-usage-service overageFor). ADDITIVE ONLY: no data changes, no constraint changes.
//
//   partner_usage_alloc_overage_ix   allocations funded by overage, by authorisation (fundingId)
//   partner_usage_rating_live_acct_ix  live (non-void) ratings by account, carrying the amount and discount
//
// Production note: the tables are empty while usage billing is off, so the build is instant; on a filled table use
// CREATE INDEX CONCURRENTLY outside a migration transaction instead.
exports.up = async function up(knex) {
  await knex.raw(`CREATE INDEX IF NOT EXISTS partner_usage_alloc_overage_ix ON "PartnerUsageAllocation" ("fundingId", id) WHERE funding = 'overage'`);
  await knex.raw(`CREATE INDEX IF NOT EXISTS partner_usage_rating_live_acct_ix ON "PartnerUsageRating" ("billingAccountId", "allocationId") INCLUDE ("amountTzs", "discountPercent", "eventId") WHERE status <> 'void'`);
};
exports.down = async function down(knex) {
  await knex.raw('DROP INDEX IF EXISTS partner_usage_rating_live_acct_ix');
  await knex.raw('DROP INDEX IF EXISTS partner_usage_alloc_overage_ix');
};
