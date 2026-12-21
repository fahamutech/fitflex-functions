// FitFlex Rewards (internal name Loyalty) · M6a — issuing and redeeming rewards (docs/loyalty-m6a-issuance-redemption.md).
//
// Additive. Reuses the M1 reward (the entitlement and the only inventory unit), the M2 completion (cards waiting for a
// reward), the M3 interruptions and expiry adjustments. Adds:
//   NEW LoyaltyRedemptionCredential  one member-shown QR token + 6-digit code per reward at a time (HMAC hashes only).
//   NEW LoyaltyRedemptionValidation  a staff member's check of a credential; consumes nothing; short-lived.
//   NEW LoyaltyRedemption            evidence of a fulfilment; never deleted; at most ONE effective row per reward (D-R47),
//                                    so a reward restored by an approved correction can be redeemed again.
//   NEW LoyaltyRedemptionCorrection  schema for M6b: partner requests / disputes decided by FitFlex (D-R34, F-M6-5).
//   NEW LoyaltyProcessorCursor       where the issuance and expiry runs continue from, so held or protected rows at the
//                                    front of the queue can never starve later ones (keyset pages; one row per processor).
//   LoyaltyReward graph gains redeemed → issued, allowed ONLY while an approved, not yet applied correction exists.
//   Wider lists: attempt outcomes, review kinds, event entities.
//
// Down refuses while any M6a row or value exists (fail closed): redemption history is never dropped by a rollback.

const M1 = require('./20270309090000-loyalty-foundation.cjs');

const CREDENTIAL_STATUSES = ['active', 'consumed', 'superseded', 'expired', 'locked'];
const REDEMPTION_STATUSES = ['effective', 'corrected'];
const CORRECTION_KINDS = ['partner_request', 'member_dispute', 'admin'];
const CORRECTION_STATUSES = ['requested', 'approved', 'rejected', 'applied'];
const OLD_OUTCOMES = ['redeemed', 'wrong_gym', 'expired_code', 'expired_reward', 'already_redeemed', 'under_review', 'not_issued', 'not_found', 'rate_limited', 'disabled'];
const OUTCOMES = [...OLD_OUTCOMES, 'validated', 'invalid_code', 'not_a_reward_code', 'held', 'paused', 'locked', 'not_allowed', 'validation_expired', 'replayed'];
const OLD_REVIEW_KINDS = ['stamp_reversed_before_redemption', 'stamp_reversed_after_redemption', 'admin_opened'];
const REVIEW_KINDS = [...OLD_REVIEW_KINDS, 'member_redemption_dispute', 'redemption_correction'];
const OLD_ENTITIES = ['enablement', 'campaign', 'terms', 'enrolment', 'reward', 'review', 'interruption', 'platform', 'lifecycle', 'availability', 'completion', 'item'];
const ENTITIES = [...OLD_ENTITIES, 'redemption', 'credential', 'correction', 'redeem_switch'];
const OLD_REWARD_MOVES = M1.GRAPHS.REWARD_MOVES;
const REWARD_MOVES = [...OLD_REWARD_MOVES, ['redeemed', 'issued']];
const NEW_TABLES = ['LoyaltyRedemptionCorrection', 'LoyaltyRedemption', 'LoyaltyRedemptionValidation', 'LoyaltyRedemptionCredential'];
// Operational position only (no history): dropped on rollback without blocking it.
const CURSOR_TABLE = 'LoyaltyProcessorCursor';

const list = values => values.map(v => `'${v}'`).join(', ');
const pairs = moves => moves.map(([a, b]) => `('${a}','${b}')`).join(', ');

async function rewardGraph(knex, moves) {
  await knex.raw(`CREATE OR REPLACE FUNCTION loyaltyreward_status_guard() RETURNS trigger AS $$
    BEGIN
      IF NEW.status IS DISTINCT FROM OLD.status
         AND (OLD.status, NEW.status) NOT IN (${pairs(moves)}) THEN
        RAISE EXCEPTION 'LoyaltyReward: status % → % is not allowed', OLD.status, NEW.status USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
}

exports.up = async function up(knex) {
  const ts = (t, name, nullable = true) => { const c = t.timestamp(name, { precision: 3 }); if (!nullable) c.notNullable(); return c; };

  await knex.schema.createTable('LoyaltyRedemptionCredential', (t) => {
    t.text('id').primary();
    t.text('rewardId').notNullable().references('id').inTable('LoyaltyReward').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('gymId').notNullable();
    t.text('userId').notNullable();
    t.text('tokenHash').notNullable();
    t.text('codeHash').notNullable();
    t.text('codeKeyId').notNullable();
    t.text('status').notNullable().defaultTo('active');
    t.integer('failedAttempts').notNullable().defaultTo(0);
    ts(t, 'issuedAt', false);
    ts(t, 'expiresAt', false);
    ts(t, 'endedAt');
    t.text('supersededBy');
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    ts(t, 'updatedAt', false).defaultTo(knex.fn.now());
    t.unique(['tokenHash']);
    t.index(['rewardId']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyRedemptionCredential"
    ADD CONSTRAINT loyaltycredential_status_check CHECK (status IN (${list(CREDENTIAL_STATUSES)})),
    ADD CONSTRAINT loyaltycredential_expiry_check CHECK ("expiresAt" > "issuedAt"),
    ADD CONSTRAINT loyaltycredential_ended_check CHECK ((status = 'active') = ("endedAt" IS NULL)),
    ADD CONSTRAINT loyaltycredential_attempts_check CHECK ("failedAttempts" >= 0)`);
  // One live credential per reward; a 6-digit code is unique among the issuing gym's live codes.
  await knex.raw(`CREATE UNIQUE INDEX loyaltycredential_one_active_uq ON "LoyaltyRedemptionCredential" ("rewardId") WHERE status = 'active'`);
  await knex.raw(`CREATE UNIQUE INDEX loyaltycredential_gym_code_uq ON "LoyaltyRedemptionCredential" ("gymId", "codeHash") WHERE status = 'active'`);
  // A credential never comes back to life and its secrets never change.
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_credential_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'LoyaltyRedemptionCredential: rows are never deleted' USING ERRCODE = 'P0001'; END IF;
      IF NEW."tokenHash" IS DISTINCT FROM OLD."tokenHash" OR NEW."codeHash" IS DISTINCT FROM OLD."codeHash" OR NEW."rewardId" IS DISTINCT FROM OLD."rewardId"
         OR NEW."gymId" IS DISTINCT FROM OLD."gymId" OR NEW."issuedAt" IS DISTINCT FROM OLD."issuedAt" OR NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt" THEN
        RAISE EXCEPTION 'LoyaltyRedemptionCredential: a credential never changes once made' USING ERRCODE = 'P0001';
      END IF;
      IF OLD.status <> 'active' AND NEW.status IS DISTINCT FROM OLD.status THEN
        RAISE EXCEPTION 'LoyaltyRedemptionCredential: % is final', OLD.status USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltycredential_guard BEFORE UPDATE OR DELETE ON "LoyaltyRedemptionCredential" FOR EACH ROW EXECUTE FUNCTION loyalty_credential_guard()`);

  await knex.schema.createTable('LoyaltyRedemptionValidation', (t) => {
    t.text('id').primary();
    t.text('rewardId').notNullable().references('id').inTable('LoyaltyReward').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('credentialId').notNullable().references('id').inTable('LoyaltyRedemptionCredential').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('gymId').notNullable();
    t.text('staffId').notNullable();
    t.text('staffRole').notNullable();
    ts(t, 'validatedAt', false);
    ts(t, 'expiresAt', false);
    ts(t, 'consumedAt');
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    t.index(['staffId', 'validatedAt']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyRedemptionValidation"
    ADD CONSTRAINT loyaltyvalidation_role_check CHECK ("staffRole" IN ('owner', 'staff')),
    ADD CONSTRAINT loyaltyvalidation_expiry_check CHECK ("expiresAt" > "validatedAt")`);

  await knex.schema.createTable('LoyaltyRedemption', (t) => {
    t.text('id').primary();
    t.text('rewardId').notNullable().references('id').inTable('LoyaltyReward').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('credentialId').notNullable().references('id').inTable('LoyaltyRedemptionCredential').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('validationId').notNullable().references('id').inTable('LoyaltyRedemptionValidation').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('campaignId').notNullable();
    t.text('gymId').notNullable();
    t.text('userId').notNullable();
    t.text('confirmedBy').notNullable();
    t.text('confirmedRole').notNullable();
    t.text('reference').notNullable();
    t.text('idempotencyKey').notNullable();
    t.jsonb('rewardSnapshot').notNullable();
    t.text('status').notNullable().defaultTo('effective');
    ts(t, 'confirmedAt', false);
    ts(t, 'correctionWindowEndsAt', false);
    ts(t, 'correctedAt');
    t.text('correctionId');
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    ts(t, 'updatedAt', false).defaultTo(knex.fn.now());
    t.unique(['reference']);
    t.unique(['idempotencyKey']);
    t.unique(['validationId']);
    t.index(['gymId', 'confirmedAt']);
    t.index(['userId', 'confirmedAt']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyRedemption"
    ADD CONSTRAINT loyaltyredemption_status_check CHECK (status IN (${list(REDEMPTION_STATUSES)})),
    ADD CONSTRAINT loyaltyredemption_role_check CHECK ("confirmedRole" IN ('owner', 'staff')),
    ADD CONSTRAINT loyaltyredemption_reference_check CHECK (reference ~ '^FFR-[0-9A-HJ-NP-Z]{6}$'),
    ADD CONSTRAINT loyaltyredemption_corrected_check CHECK ((status = 'corrected') = ("correctedAt" IS NOT NULL AND "correctionId" IS NOT NULL))`);
  // D-R47: only one effective fulfilment per reward at any time; corrected rows stay as history.
  await knex.raw(`CREATE UNIQUE INDEX loyaltyredemption_one_effective_uq ON "LoyaltyRedemption" ("rewardId") WHERE status = 'effective'`);
  // Evidence is immutable: only effective → corrected (with its correction) may change, and nothing is deleted.
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_redemption_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'LoyaltyRedemption: evidence is never deleted' USING ERRCODE = 'P0001'; END IF;
      IF (to_jsonb(NEW) - ARRAY['status', 'correctedAt', 'correctionId', 'updatedAt']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'correctedAt', 'correctionId', 'updatedAt']) THEN
        RAISE EXCEPTION 'LoyaltyRedemption: the original evidence never changes' USING ERRCODE = 'P0001';
      END IF;
      IF OLD.status = 'corrected' AND NEW IS DISTINCT FROM OLD THEN
        RAISE EXCEPTION 'LoyaltyRedemption: a corrected redemption is history' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltyredemption_guard BEFORE UPDATE OR DELETE ON "LoyaltyRedemption" FOR EACH ROW EXECUTE FUNCTION loyalty_redemption_guard()`);
  await knex.raw(`CREATE TRIGGER loyaltyredemption_no_truncate BEFORE TRUNCATE ON "LoyaltyRedemption" FOR EACH STATEMENT EXECUTE FUNCTION loyalty_append_only()`);

  // M6b decides these; M6a only fixes their shape so the correction path is provably supported (D-R47).
  await knex.schema.createTable('LoyaltyRedemptionCorrection', (t) => {
    t.text('id').primary();
    t.text('redemptionId').notNullable().references('id').inTable('LoyaltyRedemption').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('rewardId').notNullable().references('id').inTable('LoyaltyReward').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('kind').notNullable();
    t.text('status').notNullable().defaultTo('requested');
    t.text('reason').notNullable();
    t.text('requestedBy').notNullable();
    t.text('requestedRole').notNullable();
    ts(t, 'requestedAt', false);
    t.boolean('withinExpeditedWindow').notNullable().defaultTo(false);
    t.text('decidedBy');
    ts(t, 'decidedAt');
    t.text('decisionReason');
    ts(t, 'appliedAt');
    t.text('reviewId');
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    ts(t, 'updatedAt', false).defaultTo(knex.fn.now());
    t.index(['rewardId']);
    t.index(['status', 'requestedAt']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyRedemptionCorrection"
    ADD CONSTRAINT loyaltycorrection_kind_check CHECK (kind IN (${list(CORRECTION_KINDS)})),
    ADD CONSTRAINT loyaltycorrection_status_check CHECK (status IN (${list(CORRECTION_STATUSES)})),
    ADD CONSTRAINT loyaltycorrection_reason_check CHECK (length(btrim(reason)) >= 3),
    ADD CONSTRAINT loyaltycorrection_role_check CHECK ("requestedRole" IN ('owner', 'staff', 'member', 'admin')),
    ADD CONSTRAINT loyaltycorrection_decided_check CHECK ((status IN ('approved', 'rejected', 'applied')) = ("decidedBy" IS NOT NULL AND "decidedAt" IS NOT NULL AND length(btrim(COALESCE("decisionReason", ''))) >= 3)),
    ADD CONSTRAINT loyaltycorrection_applied_check CHECK ((status = 'applied') = ("appliedAt" IS NOT NULL)),
    ADD CONSTRAINT loyaltycorrection_separation_check CHECK ("decidedBy" IS NULL OR "decidedBy" <> "requestedBy")`);
  await knex.raw(`CREATE UNIQUE INDEX loyaltycorrection_one_open_uq ON "LoyaltyRedemptionCorrection" ("redemptionId") WHERE status IN ('requested', 'approved')`);
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_correction_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'LoyaltyRedemptionCorrection: rows are never deleted' USING ERRCODE = 'P0001'; END IF;
      IF NEW.status IS DISTINCT FROM OLD.status AND (OLD.status, NEW.status) NOT IN (('requested','approved'), ('requested','rejected'), ('approved','applied')) THEN
        RAISE EXCEPTION 'LoyaltyRedemptionCorrection: status % → % is not allowed', OLD.status, NEW.status USING ERRCODE = 'P0001';
      END IF;
      IF NEW."redemptionId" IS DISTINCT FROM OLD."redemptionId" OR NEW."rewardId" IS DISTINCT FROM OLD."rewardId" OR NEW.reason IS DISTINCT FROM OLD.reason
         OR NEW."requestedBy" IS DISTINCT FROM OLD."requestedBy" OR NEW."requestedAt" IS DISTINCT FROM OLD."requestedAt" THEN
        RAISE EXCEPTION 'LoyaltyRedemptionCorrection: the request never changes' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltycorrection_guard BEFORE UPDATE OR DELETE ON "LoyaltyRedemptionCorrection" FOR EACH ROW EXECUTE FUNCTION loyalty_correction_guard()`);

  // D-R47: a redeemed reward goes back to issued only through an approved correction not yet applied, and only by
  // ending its effective redemption in the same transaction (checked at commit).
  await rewardGraph(knex, REWARD_MOVES);
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_reward_restore_guard() RETURNS trigger AS $$
    BEGIN
      IF OLD.status = 'redeemed' AND NEW.status = 'issued' AND NOT EXISTS (
        SELECT 1 FROM "LoyaltyRedemptionCorrection" c WHERE c."rewardId" = NEW.id AND c.status = 'approved') THEN
        RAISE EXCEPTION 'LoyaltyReward: a redeemed reward is restored only by an approved correction' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltyreward_restore_guard BEFORE UPDATE OF status ON "LoyaltyReward" FOR EACH ROW EXECUTE FUNCTION loyalty_reward_restore_guard()`);
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_reward_effective_check() RETURNS trigger AS $$
    DECLARE n int;
    BEGIN
      SELECT count(*) INTO n FROM "LoyaltyRedemption" WHERE "rewardId" = NEW.id AND status = 'effective';
      IF NEW.status = 'redeemed' AND n <> 1 THEN
        RAISE EXCEPTION 'LoyaltyReward: a redeemed reward needs exactly one effective redemption' USING ERRCODE = 'P0001';
      END IF;
      IF NEW.status <> 'redeemed' AND n > 0 THEN
        RAISE EXCEPTION 'LoyaltyReward: only a redeemed reward has an effective redemption' USING ERRCODE = 'P0001';
      END IF;
      RETURN NULL;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE CONSTRAINT TRIGGER loyaltyreward_effective_check AFTER UPDATE OF status ON "LoyaltyReward"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status IN ('redeemed') OR OLD.status = 'redeemed') EXECUTE FUNCTION loyalty_reward_effective_check()`);

  // A1: one row per processor ('issuance', 'expiry'): the keyset position after the last record examined, or null when
  // the last pass reached the end. Recovery after an interrupted run starts from the last saved position.
  await knex.schema.createTable(CURSOR_TABLE, (t) => {
    t.text('processor').primary();
    t.jsonb('position');
    t.text('runId');
    ts(t, 'passStartedAt');
    ts(t, 'updatedAt', false).defaultTo(knex.fn.now());
  });
  await knex.raw(`ALTER TABLE "${CURSOR_TABLE}" ADD CONSTRAINT loyaltycursor_processor_check CHECK (processor IN ('issuance', 'expiry'))`);

  await knex.raw(`ALTER TABLE "LoyaltyRedemptionAttempt" DROP CONSTRAINT loyaltyredemptionattempt_outcome_check,
    ADD CONSTRAINT loyaltyredemptionattempt_outcome_check CHECK (outcome IN (${list(OUTCOMES)}))`);
  await knex.raw(`ALTER TABLE "LoyaltyRewardReview" DROP CONSTRAINT loyaltyrewardreview_kind_check,
    ADD CONSTRAINT loyaltyrewardreview_kind_check CHECK (kind IN (${list(REVIEW_KINDS)}))`);
  await knex.raw(`ALTER TABLE "LoyaltyEvent" DROP CONSTRAINT loyaltyevent_entity_check,
    ADD CONSTRAINT loyaltyevent_entity_check CHECK ("entityType" IN (${list(ENTITIES)}))`);
};

exports.down = async function down(knex) {
  const blockers = [
    ...NEW_TABLES.map(t => [t, `SELECT count(*)::int AS n FROM "${t}"`]),
    ['LoyaltyRedemptionAttempt (M6a outcomes)', `SELECT count(*)::int AS n FROM "LoyaltyRedemptionAttempt" WHERE outcome NOT IN (${list(OLD_OUTCOMES)})`],
    ['LoyaltyRewardReview (M6a kinds)', `SELECT count(*)::int AS n FROM "LoyaltyRewardReview" WHERE kind NOT IN (${list(OLD_REVIEW_KINDS)})`],
    ['LoyaltyEvent (M6a entities)', `SELECT count(*)::int AS n FROM "LoyaltyEvent" WHERE "entityType" NOT IN (${list(OLD_ENTITIES)})`],
  ];
  for (const [what, sql] of blockers) {
    const n = (await knex.raw(sql)).rows[0].n;
    if (n > 0) throw new Error(`loyalty-redemption down: ${what} has ${n} row(s); rollback fails closed so redemption history is kept`);
  }
  await knex.raw(`ALTER TABLE "LoyaltyEvent" DROP CONSTRAINT loyaltyevent_entity_check,
    ADD CONSTRAINT loyaltyevent_entity_check CHECK ("entityType" IN (${list(OLD_ENTITIES)}))`);
  await knex.raw(`ALTER TABLE "LoyaltyRewardReview" DROP CONSTRAINT loyaltyrewardreview_kind_check,
    ADD CONSTRAINT loyaltyrewardreview_kind_check CHECK (kind IN (${list(OLD_REVIEW_KINDS)}))`);
  await knex.raw(`ALTER TABLE "LoyaltyRedemptionAttempt" DROP CONSTRAINT loyaltyredemptionattempt_outcome_check,
    ADD CONSTRAINT loyaltyredemptionattempt_outcome_check CHECK (outcome IN (${list(OLD_OUTCOMES)}))`);
  await knex.raw('DROP TRIGGER IF EXISTS loyaltyreward_effective_check ON "LoyaltyReward"');
  await knex.raw('DROP FUNCTION IF EXISTS loyalty_reward_effective_check()');
  await knex.raw('DROP TRIGGER IF EXISTS loyaltyreward_restore_guard ON "LoyaltyReward"');
  await knex.raw('DROP FUNCTION IF EXISTS loyalty_reward_restore_guard()');
  await rewardGraph(knex, OLD_REWARD_MOVES);
  await knex.schema.dropTableIfExists(CURSOR_TABLE);
  for (const t of NEW_TABLES) await knex.schema.dropTable(t);
  for (const f of ['loyalty_correction_guard', 'loyalty_redemption_guard', 'loyalty_credential_guard']) await knex.raw(`DROP FUNCTION IF EXISTS ${f}()`);
};

exports.GRAPHS = { REWARD_MOVES };
