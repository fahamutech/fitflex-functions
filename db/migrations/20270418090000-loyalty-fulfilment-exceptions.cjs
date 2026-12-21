// FitFlex Rewards (internal name Loyalty) · M6d — physical fulfilment at the counter (D-R62, D-R66).
//
//   LoyaltyRedemptionValidation gains endedAt / endReason / endedBy: staff can end a validation without giving the reward,
//     either by cancelling it or because the reward is not physically available. A validation that ended can never be
//     confirmed. Nothing else changes: the reward stays issued, the code stays as it was, inventory is untouched.
//   NEW LoyaltyFulfilmentException: "the reward was not available at the counter" with a structured reason, the person who
//     reported it and their role. One per validation (unique), so retries never record a second incident. Kept for M8
//     partner fulfilment monitoring (D-R66). Never deleted.
//   Attempt outcomes gain 'cancelled' and 'unavailable' (validation-to-outcome durations for M8 come from these rows).
//   D-R68: a second report for the same reward at the same gym within 24 hours is kept as its own row with duplicateOf
//     pointing at the incident it repeats; only rows with duplicateOf NULL are distinct incidents.
//   NEW LoyaltyFulfilmentResolution (D-R68): append-only; an incident is resolved when the reward is later given
//     ('redeemed') or a FitFlex admin resolves or dismisses it. The 24-hour member notice is a display window only.
//   NEW LoyaltyFulfilmentSignal (D-R69): monitoring signals opened by configurable thresholds (operations review, reward
//     investigation, partner performance review, campaign unavailability) and 'extension_limit' (D-R67: the automatic
//     7-day protection reached its limit; while open the reward cannot expire). Information only: nothing is penalised.
//
// Down refuses while any exception row or ended validation exists (fail closed): operational evidence is never dropped.

const OLD_OUTCOMES = ['redeemed', 'wrong_gym', 'expired_code', 'expired_reward', 'already_redeemed', 'under_review', 'not_issued', 'not_found', 'rate_limited',
  'disabled', 'validated', 'invalid_code', 'not_a_reward_code', 'held', 'paused', 'locked', 'not_allowed', 'validation_expired', 'replayed'];
const OUTCOMES = [...OLD_OUTCOMES, 'cancelled', 'unavailable'];
const END_REASONS = ['cancelled', 'reward_unavailable'];
const REASONS = ['out_of_stock', 'item_damaged', 'service_unavailable', 'staff_unavailable', 'other'];
const ROLES = ['owner', 'staff'];
const RESOLUTIONS = ['redeemed', 'admin_resolved', 'admin_dismissed'];
const SIGNALS = ['gym_operations_review', 'reward_investigation', 'gym_performance_review', 'campaign_unavailability', 'extension_limit'];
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
    t.text('duplicateOf').references('id').inTable('LoyaltyFulfilmentException').onDelete('RESTRICT').onUpdate('CASCADE');
    t.index(['gymId', 'at']);
    t.index(['rewardId', 'at']);
    t.index(['campaignId', 'at']);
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

  await knex.raw(`ALTER TABLE "LoyaltyFulfilmentException" ADD CONSTRAINT loyaltyfulfilment_not_self_check CHECK ("duplicateOf" IS NULL OR "duplicateOf" <> id)`);

  await knex.schema.createTable('LoyaltyFulfilmentResolution', (t) => {
    t.text('id').primary();
    t.text('exceptionId').notNullable().unique().references('id').inTable('LoyaltyFulfilmentException').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('resolution').notNullable();
    t.text('resolvedBy').notNullable();
    t.text('redemptionId');
    t.text('note');
    ts(t, 'at', false);
  });
  await knex.raw(`ALTER TABLE "LoyaltyFulfilmentResolution"
    ADD CONSTRAINT loyaltyfulfilres_resolution_check CHECK (resolution IN (${list(RESOLUTIONS)})),
    ADD CONSTRAINT loyaltyfulfilres_note_check CHECK (note IS NULL OR char_length(note) <= 500),
    ADD CONSTRAINT loyaltyfulfilres_redeemed_check CHECK ((resolution = 'redeemed') = ("redemptionId" IS NOT NULL))`);
  await knex.raw(`CREATE TRIGGER loyaltyfulfilres_append_only BEFORE UPDATE OR DELETE ON "LoyaltyFulfilmentResolution"
    FOR EACH ROW EXECUTE FUNCTION loyalty_fulfilment_guard()`);

  await knex.schema.createTable('LoyaltyFulfilmentSignal', (t) => {
    t.text('id').primary();
    t.text('kind').notNullable();
    t.text('subjectKey').notNullable();   // gym:<id> | reward:<id> | campaign:<id>
    t.text('gymId');
    t.text('campaignId');
    t.text('rewardId');
    t.integer('count').notNullable();
    t.integer('attempts');                 // campaign_unavailability only: qualifying fulfilment attempts in the window
    t.jsonb('threshold').notNullable();   // the configured rule that opened it
    ts(t, 'windowFrom', false);
    ts(t, 'windowTo', false);
    t.text('priority').notNullable().defaultTo('normal');
    t.text('status').notNullable().defaultTo('open');
    ts(t, 'openedAt', false);
    ts(t, 'updatedAt', false);
    ts(t, 'closedAt');
    t.text('closedBy');
    t.text('closeNote');
    t.index(['status', 'openedAt']);
    t.index(['rewardId']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyFulfilmentSignal"
    ADD CONSTRAINT loyaltyfulfilsig_kind_check CHECK (kind IN (${list(SIGNALS)})),
    ADD CONSTRAINT loyaltyfulfilsig_status_check CHECK (status IN ('open', 'closed')),
    ADD CONSTRAINT loyaltyfulfilsig_priority_check CHECK (priority IN ('normal', 'high')),
    ADD CONSTRAINT loyaltyfulfilsig_closed_check CHECK ((status = 'closed') = ("closedAt" IS NOT NULL) AND ("closedAt" IS NULL) = ("closedBy" IS NULL)),
    ADD CONSTRAINT loyaltyfulfilsig_note_check CHECK ("closeNote" IS NULL OR char_length("closeNote") <= 500)`);
  await knex.raw(`CREATE UNIQUE INDEX loyaltyfulfilsig_one_open_uq ON "LoyaltyFulfilmentSignal" (kind, "subjectKey") WHERE status = 'open'`);

  await knex.raw(`ALTER TABLE "LoyaltyRedemptionAttempt" DROP CONSTRAINT loyaltyredemptionattempt_outcome_check,
    ADD CONSTRAINT loyaltyredemptionattempt_outcome_check CHECK (outcome IN (${list(OUTCOMES)}))`);
};

exports.down = async function down(knex) {
  const blockers = [
    ['LoyaltyFulfilmentException', 'SELECT count(*)::int AS n FROM "LoyaltyFulfilmentException"'],
    ['LoyaltyFulfilmentResolution', 'SELECT count(*)::int AS n FROM "LoyaltyFulfilmentResolution"'],
    ['LoyaltyFulfilmentSignal', 'SELECT count(*)::int AS n FROM "LoyaltyFulfilmentSignal"'],
    ['LoyaltyRedemptionValidation (ended)', 'SELECT count(*)::int AS n FROM "LoyaltyRedemptionValidation" WHERE "endedAt" IS NOT NULL'],
    ['LoyaltyRedemptionAttempt (M6d outcomes)', `SELECT count(*)::int AS n FROM "LoyaltyRedemptionAttempt" WHERE outcome IN ('cancelled', 'unavailable')`],
  ];
  for (const [what, sql] of blockers) {
    const n = (await knex.raw(sql)).rows[0].n;
    if (n > 0) throw new Error(`loyalty-fulfilment-exceptions down: ${what} has ${n} row(s); rollback fails closed so fulfilment evidence is kept`);
  }
  await knex.raw(`ALTER TABLE "LoyaltyRedemptionAttempt" DROP CONSTRAINT loyaltyredemptionattempt_outcome_check,
    ADD CONSTRAINT loyaltyredemptionattempt_outcome_check CHECK (outcome IN (${list(OLD_OUTCOMES)}))`);
  await knex.schema.dropTable('LoyaltyFulfilmentSignal');
  await knex.raw('DROP TRIGGER IF EXISTS loyaltyfulfilres_append_only ON "LoyaltyFulfilmentResolution"');
  await knex.schema.dropTable('LoyaltyFulfilmentResolution');
  await knex.raw('DROP TRIGGER IF EXISTS loyaltyfulfilment_append_only ON "LoyaltyFulfilmentException"');
  await knex.schema.dropTable('LoyaltyFulfilmentException');
  await knex.raw('DROP FUNCTION IF EXISTS loyalty_fulfilment_guard()');
  await knex.raw(`ALTER TABLE "LoyaltyRedemptionValidation" DROP CONSTRAINT loyaltyvalidation_end_reason_check,
    DROP CONSTRAINT loyaltyvalidation_end_check, DROP CONSTRAINT loyaltyvalidation_end_or_consumed_check`);
  await knex.schema.alterTable('LoyaltyRedemptionValidation', (t) => { t.dropColumn('endedAt'); t.dropColumn('endReason'); t.dropColumn('endedBy'); });
};

exports.REASONS = REASONS;
exports.RESOLUTIONS = RESOLUTIONS;
exports.SIGNALS = SIGNALS;
