// FitFlex Rewards (internal name Loyalty) · M6d — physical fulfilment at the counter (D-R62, D-R66).
//
//   LoyaltyRedemptionValidation gains endedAt / endReason / endedBy: staff can end a validation without giving the reward,
//     either by cancelling it or because the reward is not physically available. A validation that ended can never be
//     confirmed. Nothing else changes: the reward stays issued, the code stays as it was, inventory is untouched.
//   NEW LoyaltyFulfilmentException: "the reward was not available at the counter" with a structured reason, the person who
//     reported it and their role. One per validation (unique), so retries never record a second incident. Kept for M8
//     partner fulfilment monitoring (D-R66). Never deleted.
//   Attempt outcomes gain 'cancelled' and 'unavailable' (validation-to-outcome durations for M8 come from these rows).
//
// Down refuses while any exception row or ended validation exists (fail closed): operational evidence is never dropped.

const OLD_OUTCOMES = ['redeemed', 'wrong_gym', 'expired_code', 'expired_reward', 'already_redeemed', 'under_review', 'not_issued', 'not_found', 'rate_limited',
  'disabled', 'validated', 'invalid_code', 'not_a_reward_code', 'held', 'paused', 'locked', 'not_allowed', 'validation_expired', 'replayed'];
const OUTCOMES = [...OLD_OUTCOMES, 'cancelled', 'unavailable'];
const END_REASONS = ['cancelled', 'reward_unavailable'];
const REASONS = ['out_of_stock', 'item_damaged', 'service_unavailable', 'staff_unavailable', 'other'];
const ROLES = ['owner', 'staff'];
const list = values => values.map(v => `'${v}'`).join(', ');

exports.up = async function up(knex) {
  const ts = (t, name, nullable = true) => { const c = t.timestamp(name, { precision: 3 }); if (!nullable) c.notNullable(); return c; };
  await knex.schema.alterTable('LoyaltyRedemptionValidation', (t) => {
    ts(t, 'endedAt');
    t.text('endReason');
    t.text('endedBy');
  });
  await knex.raw(`ALTER TABLE "LoyaltyRedemptionValidation"
    ADD CONSTRAINT loyaltyvalidation_end_reason_check CHECK ("endReason" IS NULL OR "endReason" IN (${list(END_REASONS)})),
    ADD CONSTRAINT loyaltyvalidation_end_check CHECK (("endedAt" IS NULL) = ("endReason" IS NULL) AND ("endedAt" IS NULL) = ("endedBy" IS NULL)),
    ADD CONSTRAINT loyaltyvalidation_end_or_consumed_check CHECK ("endedAt" IS NULL OR "consumedAt" IS NULL)`);

  await knex.schema.createTable('LoyaltyFulfilmentException', (t) => {
    t.text('id').primary();
    t.text('validationId').notNullable().unique().references('id').inTable('LoyaltyRedemptionValidation').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('rewardId').notNullable().references('id').inTable('LoyaltyReward').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('campaignId').notNullable();
    t.text('gymId').notNullable();
    t.text('reportedBy').notNullable();
    t.text('reportedRole').notNullable();
    t.text('reason').notNullable();
    t.text('note');
    ts(t, 'validatedAt', false);
    ts(t, 'at', false);
    t.index(['gymId', 'at']);
    t.index(['rewardId', 'at']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyFulfilmentException"
    ADD CONSTRAINT loyaltyfulfilment_reason_check CHECK (reason IN (${list(REASONS)})),
    ADD CONSTRAINT loyaltyfulfilment_role_check CHECK ("reportedRole" IN (${list(ROLES)})),
    ADD CONSTRAINT loyaltyfulfilment_note_check CHECK (note IS NULL OR char_length(note) <= 500),
    ADD CONSTRAINT loyaltyfulfilment_other_check CHECK (reason <> 'other' OR char_length(coalesce(note, '')) >= 3)`);
  // Append-only evidence.
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_fulfilment_guard() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'LoyaltyFulfilmentException is append-only' USING ERRCODE = 'P0001'; END; $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltyfulfilment_append_only BEFORE UPDATE OR DELETE ON "LoyaltyFulfilmentException"
    FOR EACH ROW EXECUTE FUNCTION loyalty_fulfilment_guard()`);

  await knex.raw(`ALTER TABLE "LoyaltyRedemptionAttempt" DROP CONSTRAINT loyaltyredemptionattempt_outcome_check,
    ADD CONSTRAINT loyaltyredemptionattempt_outcome_check CHECK (outcome IN (${list(OUTCOMES)}))`);
};

exports.down = async function down(knex) {
  const blockers = [
    ['LoyaltyFulfilmentException', 'SELECT count(*)::int AS n FROM "LoyaltyFulfilmentException"'],
    ['LoyaltyRedemptionValidation (ended)', 'SELECT count(*)::int AS n FROM "LoyaltyRedemptionValidation" WHERE "endedAt" IS NOT NULL'],
    ['LoyaltyRedemptionAttempt (M6d outcomes)', `SELECT count(*)::int AS n FROM "LoyaltyRedemptionAttempt" WHERE outcome IN ('cancelled', 'unavailable')`],
  ];
  for (const [what, sql] of blockers) {
    const n = (await knex.raw(sql)).rows[0].n;
    if (n > 0) throw new Error(`loyalty-fulfilment-exceptions down: ${what} has ${n} row(s); rollback fails closed so fulfilment evidence is kept`);
  }
  await knex.raw(`ALTER TABLE "LoyaltyRedemptionAttempt" DROP CONSTRAINT loyaltyredemptionattempt_outcome_check,
    ADD CONSTRAINT loyaltyredemptionattempt_outcome_check CHECK (outcome IN (${list(OLD_OUTCOMES)}))`);
  await knex.raw('DROP TRIGGER IF EXISTS loyaltyfulfilment_append_only ON "LoyaltyFulfilmentException"');
  await knex.schema.dropTable('LoyaltyFulfilmentException');
  await knex.raw('DROP FUNCTION IF EXISTS loyalty_fulfilment_guard()');
  await knex.raw(`ALTER TABLE "LoyaltyRedemptionValidation" DROP CONSTRAINT loyaltyvalidation_end_reason_check,
    DROP CONSTRAINT loyaltyvalidation_end_check, DROP CONSTRAINT loyaltyvalidation_end_or_consumed_check`);
  await knex.schema.alterTable('LoyaltyRedemptionValidation', (t) => { t.dropColumn('endedAt'); t.dropColumn('endReason'); t.dropColumn('endedBy'); });
};

exports.REASONS = REASONS;
