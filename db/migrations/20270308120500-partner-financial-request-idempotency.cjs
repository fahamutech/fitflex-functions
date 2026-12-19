// P5c · owner decision 2026-12-16 §5 (R-14): request idempotency and business-duplicate detection for financial requests.
//
// idempotencyKey: optional, given by the client (Idempotency-Key header or body). One key per person: the same key and the
// same canonical request returns the original; the same key and a different request is refused (idempotency_key_conflict).
// requestHash: hash of the canonical request as sent (kind + payload). businessHash: hash of kind + account + the
// normalised payload the handler prepared; equal hashes from different keys are flagged as a possible duplicate, never
// refused automatically (an approver acknowledges them).
//
// Additive: three nullable columns and two indexes. down drops them (nothing else depends on them).
exports.up = async function up(knex) {
  await knex.schema.alterTable('PartnerFinancialRequest', (t) => {
    t.text('idempotencyKey');
    t.text('requestHash');
    t.text('businessHash');
  });
  await knex.raw('CREATE UNIQUE INDEX partner_fin_request_idem_uq ON "PartnerFinancialRequest" ("requestedBy", "idempotencyKey") WHERE "idempotencyKey" IS NOT NULL');
  await knex.raw('CREATE INDEX partner_fin_request_business_idx ON "PartnerFinancialRequest" ("businessHash", "requestedAt") WHERE "businessHash" IS NOT NULL');
};

exports.down = async function down(knex) {
  await knex.raw('DROP INDEX IF EXISTS partner_fin_request_business_idx');
  await knex.raw('DROP INDEX IF EXISTS partner_fin_request_idem_uq');
  await knex.schema.alterTable('PartnerFinancialRequest', (t) => {
    t.dropColumn('businessHash');
    t.dropColumn('requestHash');
    t.dropColumn('idempotencyKey');
  });
};
