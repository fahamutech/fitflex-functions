// FitFlex Rewards (internal name: Loyalty) · M2 — campaign management, governance, lifecycle and the two M1 follow-ups.
// Owner instructions 2026-12-17 (M2, D-R17..D-R20). docs/loyalty-m2-campaign-management.md describes every change.
//
// DORMANT: only routes behind LOYALTY + LOYALTY_CAMPAIGNS (and the lifecycle processor behind LOYALTY_LIFECYCLE) use
// what this adds. Nothing here touches Checkin, Subscription, Payment, settlement or billing tables.
//
// What changes (each has a spec in specs/loyalty-m2-schema.specs.mjs):
//   LoyaltyCampaign      + 'closing' status (D-R19): a campaign whose attendance window has ended (end date reached, or
//                          cancelled while running) waits there until a reconciliation run covering the whole window has
//                          finished; only then can it become completed / cancelled and release reservations. The direct
//                          active|paused → completed|cancelled moves are removed, so nothing can skip that wait.
//                        + attendanceCutoffAt (the end of qualifying attendance), holdKind (D-R18), finalisedAt,
//                          finaliseRunId. startsAt is fixed once submitted; endsAt and inventoryTotal only ever rise.
//   LoyaltyCampaignTerms + submittedBy, proposedEndsAt (a revision may extend the campaign; applied on approval);
//                          nobody approves terms they created or submitted (CHECK; the service also compares persons).
//   LoyaltyReward        + originalExpiresAt (D-R17 audit: the expiry the reward was issued with); a reservation is
//                          released for a campaign reason only once its campaign is finalised.
//   LoyaltyReconcileRun  + finalisable, openItems: the reconciler (M3/M4) states whether nothing is left to decide.
//   LoyaltyEvent         + termsId, requestId; entity types interruption / platform / lifecycle.
//   NEW LoyaltyStampDayClaim            one live stamp per member, gym and EAT business date, kept by trigger from the
//                                       stamp ledger: concurrent earns for the same day collide on a unique index; a
//                                       reversal frees the day; a restore takes it back only if it is still free.
//   NEW LoyaltyRedemptionInterruption   periods in which FitFlex prevented redemption (D-R17/D-R18), by scope.
//   NEW LoyaltyRewardExpiryAdjustment   APPEND-ONLY history of every expiry change, unique per reward and basis.
//   NEW LoyaltyEnrolmentAttempt         APPEND-ONLY record of enrolment attempts incl. capacity refusals (D-R20).
//
// Down refuses while any campaign-level Loyalty data exists (fail closed), then restores the M1 definitions exactly.

const M1 = require('./20270309090000-loyalty-foundation.cjs');

const CAMPAIGN_STATUSES = ['draft', 'pending_approval', 'scheduled', 'active', 'paused', 'closing', 'completed', 'cancelled'];
const HOLD_KINDS = ['voluntary', 'commercial_restriction', 'admin_suspension', 'suspected_fraud', 'safety_compliance', 'permanent_closure'];
const END_REASONS = ['ended', 'cancelled'];
const SCOPES = ['global', 'gym', 'campaign', 'reward'];
const CAUSES = ['redeem_switch_off', 'campaign_hold', 'gym_restriction', 'reward_review', 'admin'];
const ATTEMPT_OUTCOMES = ['enrolled', 'capacity_full', 'not_eligible', 'campaign_not_open', 'already_enrolled', 'gym_unavailable', 'disabled'];
const EVENT_ENTITIES = ['enablement', 'campaign', 'terms', 'enrolment', 'reward', 'review', 'interruption', 'platform', 'lifecycle'];
const M1_EVENT_ENTITIES = ['enablement', 'campaign', 'terms', 'enrolment', 'reward', 'review'];

// M2 campaign graph. closing is the only way out of a campaign that ran (D-R19).
const CAMPAIGN_MOVES = [
  ['draft', 'pending_approval'], ['draft', 'cancelled'],
  ['pending_approval', 'draft'], ['pending_approval', 'scheduled'], ['pending_approval', 'cancelled'],
  ['scheduled', 'active'], ['scheduled', 'paused'], ['scheduled', 'cancelled'], ['scheduled', 'closing'],
  ['active', 'paused'], ['active', 'closing'],
  ['paused', 'active'], ['paused', 'closing'],
  ['closing', 'completed'], ['closing', 'cancelled'],
];
const { ENROLMENT_MOVES, REWARD_MOVES, REVIEW_MOVES } = M1.GRAPHS;

const NEW_TABLES = ['LoyaltyRewardExpiryAdjustment', 'LoyaltyRedemptionInterruption', 'LoyaltyStampDayClaim', 'LoyaltyEnrolmentAttempt'];
const APPEND_ONLY = ['LoyaltyRewardExpiryAdjustment', 'LoyaltyEnrolmentAttempt'];
const TERMS_FREE = ['status', 'submittedAt', 'submittedBy', 'decidedBy', 'decidedAt', 'decisionReason', 'updatedAt'];
const M1_TERMS_FREE = ['status', 'submittedAt', 'decidedBy', 'decidedAt', 'decisionReason', 'updatedAt'];

const list = values => values.map(v => `'${v}'`).join(', ');
const pairs = moves => moves.map(([a, b]) => `('${a}','${b}')`).join(', ');
const arr = values => `ARRAY[${list(values)}]`;

async function campaignGraph(knex, moves) {
  await knex.raw(`CREATE OR REPLACE FUNCTION loyaltycampaign_status_guard() RETURNS trigger AS $$
    BEGIN
      IF NEW.status IS DISTINCT FROM OLD.status
         AND (OLD.status, NEW.status) NOT IN (${pairs(moves)}) THEN
        RAISE EXCEPTION 'LoyaltyCampaign: status % → % is not allowed', OLD.status, NEW.status USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
}

async function termsGuard(knex, free) {
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_terms_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'LoyaltyCampaignTerms: only a draft can be deleted' USING ERRCODE = 'P0001'; END IF;
        RETURN OLD;
      END IF;
      IF OLD.status <> 'draft' AND (to_jsonb(NEW) - ${arr(free)}) <> (to_jsonb(OLD) - ${arr(free)}) THEN
        RAISE EXCEPTION 'LoyaltyCampaignTerms: submitted terms cannot be edited; make a new version' USING ERRCODE = 'P0001';
      END IF;
      IF NEW.status IS DISTINCT FROM OLD.status AND (OLD.status, NEW.status) NOT IN (
        ('draft','pending_approval'), ('draft','withdrawn'), ('pending_approval','approved'), ('pending_approval','rejected'),
        ('pending_approval','withdrawn'), ('approved','superseded')) THEN
        RAISE EXCEPTION 'LoyaltyCampaignTerms: status % → % is not allowed', OLD.status, NEW.status USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
}

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  const ts = (t, name, nullable = true) => { const c = t.timestamp(name, { precision: 3 }); if (!nullable) c.notNullable(); return c; };

  // ── LoyaltyCampaign ──────────────────────────────────────────────────────
  await knex.schema.alterTable('LoyaltyCampaign', (t) => {
    t.text('holdKind');
    ts(t, 'attendanceCutoffAt');
    ts(t, 'finalisedAt');
    t.text('finaliseRunId').references('id').inTable('LoyaltyReconcileRun').onDelete('RESTRICT').onUpdate('CASCADE');
  });
  await knex.raw(`ALTER TABLE "LoyaltyCampaign" DROP CONSTRAINT loyaltycampaign_status_check,
    ADD CONSTRAINT loyaltycampaign_status_check CHECK (status IN (${list(CAMPAIGN_STATUSES)})),
    ADD CONSTRAINT loyaltycampaign_hold_kind_check CHECK ("holdKind" IS NULL OR "holdKind" IN (${list(HOLD_KINDS)})),
    ADD CONSTRAINT loyaltycampaign_hold_kind_paused_check CHECK (("holdKind" IS NOT NULL) = (status = 'paused')),
    ADD CONSTRAINT loyaltycampaign_hold_kind_holder_check CHECK ("holdKind" IS NULL OR ("holdKind" = 'voluntary') = ("holdBy" = 'owner')),
    ADD CONSTRAINT loyaltycampaign_end_reason_check CHECK ("endReason" IS NULL OR status NOT IN ('closing', 'completed') OR "endReason" IN (${list(END_REASONS)})),
    ADD CONSTRAINT loyaltycampaign_closing_check CHECK (status <> 'closing' OR ("attendanceCutoffAt" IS NOT NULL AND "endReason" IN (${list(END_REASONS)}))),
    ADD CONSTRAINT loyaltycampaign_final_check CHECK (("finalisedAt" IS NOT NULL) = ("finaliseRunId" IS NOT NULL)
      AND ("finalisedAt" IS NULL OR status IN ('completed', 'cancelled')))`);
  await campaignGraph(knex, CAMPAIGN_MOVES);
  // Fields that existing commitments depend on (D-R13, §6 decision matrix): fixed or only rising once submitted.
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_campaign_guard() RETURNS trigger AS $$
    DECLARE run record;
    BEGIN
      -- A pause always says why (D-R18). Writers that name only the holder (M1 code) get the holder's default kind.
      IF NEW.status = 'paused' AND NEW."holdKind" IS NULL THEN
        NEW."holdKind" := CASE NEW."holdBy" WHEN 'owner' THEN 'voluntary' WHEN 'admin' THEN 'admin_suspension' WHEN 'system' THEN 'commercial_restriction' END;
      ELSIF NEW.status <> 'paused' THEN
        NEW."holdKind" := NULL;
      END IF;
      IF NEW."gymId" IS DISTINCT FROM OLD."gymId" THEN
        RAISE EXCEPTION 'LoyaltyCampaign: a campaign never moves to another gym' USING ERRCODE = 'P0001';
      END IF;
      IF OLD.status <> 'draft' THEN
        IF NEW."startsAt" IS DISTINCT FROM OLD."startsAt" THEN
          RAISE EXCEPTION 'LoyaltyCampaign: the start date is fixed once submitted' USING ERRCODE = 'P0001';
        END IF;
        IF NEW."endsAt" < OLD."endsAt" THEN
          RAISE EXCEPTION 'LoyaltyCampaign: the end date can only be extended once submitted' USING ERRCODE = 'P0001';
        END IF;
        IF NEW."endsAt" > OLD."endsAt" AND OLD.status IN ('closing', 'completed', 'cancelled') THEN
          RAISE EXCEPTION 'LoyaltyCampaign: an ended campaign cannot be extended' USING ERRCODE = 'P0001';
        END IF;
        IF NEW."inventoryTotal" < OLD."inventoryTotal" THEN
          RAISE EXCEPTION 'LoyaltyCampaign: inventory can only be increased once submitted' USING ERRCODE = 'P0001';
        END IF;
      END IF;
      IF OLD."attendanceCutoffAt" IS NOT NULL AND NEW."attendanceCutoffAt" IS DISTINCT FROM OLD."attendanceCutoffAt" THEN
        RAISE EXCEPTION 'LoyaltyCampaign: the attendance cut-off is fixed once set' USING ERRCODE = 'P0001';
      END IF;
      -- A scheduled campaign holding reservations is not cancelled outright: it closes first (D-R19).
      IF OLD.status = 'scheduled' AND NEW.status = 'cancelled' AND OLD."committedCount" > 0 THEN
        RAISE EXCEPTION 'LoyaltyCampaign: a campaign with reservations is cancelled through closing' USING ERRCODE = 'P0001';
      END IF;
      -- D-R19: a closing campaign is finalised only on a finished reconciliation run that covered its whole
      -- attendance window, started after the cut-off, and found nothing left to decide.
      IF OLD.status = 'closing' AND NEW.status IN ('completed', 'cancelled') THEN
        IF (OLD."endReason" = 'cancelled') <> (NEW.status = 'cancelled') THEN
          RAISE EXCEPTION 'LoyaltyCampaign: a % campaign cannot finalise as %', OLD."endReason", NEW.status USING ERRCODE = 'P0001';
        END IF;
        SELECT * INTO run FROM "LoyaltyReconcileRun" WHERE id = NEW."finaliseRunId";
        IF run.id IS NULL OR run."campaignId" IS DISTINCT FROM NEW.id OR run.status <> 'finished' OR NOT run.finalisable
           OR run."windowFrom" > NEW."startsAt" OR run."windowTo" < NEW."attendanceCutoffAt" OR run."startedAt" < NEW."attendanceCutoffAt" THEN
          RAISE EXCEPTION 'LoyaltyCampaign: finalisation needs a finished, finalisable reconciliation run covering the whole attendance window' USING ERRCODE = 'P0001';
        END IF;
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltycampaign_guard BEFORE UPDATE ON "LoyaltyCampaign" FOR EACH ROW EXECUTE FUNCTION loyalty_campaign_guard()`);

  // ── LoyaltyCampaignTerms ─────────────────────────────────────────────────
  await knex.schema.alterTable('LoyaltyCampaignTerms', (t) => {
    t.text('submittedBy');
    ts(t, 'proposedEndsAt');
  });
  await knex.raw(`ALTER TABLE "LoyaltyCampaignTerms"
    ADD CONSTRAINT loyaltycampaignterms_self_approval_check CHECK (status <> 'approved' OR ("decidedBy" <> "createdBy" AND "decidedBy" IS DISTINCT FROM "submittedBy"))`);
  await termsGuard(knex, TERMS_FREE);

  // ── LoyaltyReward ────────────────────────────────────────────────────────
  await knex.schema.alterTable('LoyaltyReward', (t) => { ts(t, 'originalExpiresAt'); });
  await knex.raw(`UPDATE "LoyaltyReward" SET "originalExpiresAt" = "expiresAt" WHERE "expiresAt" IS NOT NULL`);
  await knex.raw(`ALTER TABLE "LoyaltyReward"
    ADD CONSTRAINT loyaltyreward_original_expiry_check CHECK (("originalExpiresAt" IS NULL) = ("expiresAt" IS NULL))`);
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_reward_release_guard() RETURNS trigger AS $$
    DECLARE c record;
    BEGIN
      -- The first expiry a reward gets is its original expiry (D-R17 audit); later changes keep it.
      IF NEW."originalExpiresAt" IS NULL AND OLD."originalExpiresAt" IS NULL AND NEW."expiresAt" IS NOT NULL THEN
        NEW."originalExpiresAt" := NEW."expiresAt";
      END IF;
      IF NEW."originalExpiresAt" IS DISTINCT FROM OLD."originalExpiresAt" AND OLD."originalExpiresAt" IS NOT NULL THEN
        RAISE EXCEPTION 'LoyaltyReward: the original expiry is history and never changes' USING ERRCODE = 'P0001';
      END IF;
      IF NEW.status = 'released' AND OLD.status <> 'released' AND NEW."releaseReason" LIKE 'campaign_%' THEN
        SELECT status INTO c FROM "LoyaltyCampaign" WHERE id = NEW."campaignId";
        IF c.status NOT IN ('completed', 'cancelled') THEN
          RAISE EXCEPTION 'LoyaltyReward: a reservation is released for its campaign only after the campaign is finalised' USING ERRCODE = 'P0001';
        END IF;
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltyreward_release_guard BEFORE UPDATE ON "LoyaltyReward" FOR EACH ROW EXECUTE FUNCTION loyalty_reward_release_guard()`);

  // ── LoyaltyReconcileRun ──────────────────────────────────────────────────
  await knex.schema.alterTable('LoyaltyReconcileRun', (t) => {
    t.boolean('finalisable').notNullable().defaultTo(false);
    t.integer('openItems');
  });
  await knex.raw(`ALTER TABLE "LoyaltyReconcileRun"
    ADD CONSTRAINT loyaltyreconcilerun_finalisable_check CHECK (NOT finalisable OR (status = 'finished' AND coalesce("openItems", 0) = 0))`);

  // ── LoyaltyEvent ─────────────────────────────────────────────────────────
  await knex.schema.alterTable('LoyaltyEvent', (t) => {
    t.text('termsId');
    t.text('requestId');
    t.index(['campaignId', 'at']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyEvent" DROP CONSTRAINT loyaltyevent_entity_check,
    ADD CONSTRAINT loyaltyevent_entity_check CHECK ("entityType" IN (${list(EVENT_ENTITIES)}))`);

  // ── LoyaltyStampDayClaim (M1 follow-up: daily stamp integrity) ───────────
  await knex.schema.createTable('LoyaltyStampDayClaim', (t) => {
    t.text('earnEntryId').primary().references('id').inTable('LoyaltyStampEntry').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('userId').references('id').inTable('User').onDelete('SET NULL').onUpdate('CASCADE');
    t.text('gymId').notNullable();
    t.text('campaignId').notNullable();
    t.text('businessDate').notNullable();
    t.boolean('active').notNullable().defaultTo(true);
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    ts(t, 'updatedAt', false).defaultTo(knex.fn.now());
  });
  await knex.raw(`CREATE UNIQUE INDEX loyaltystampdayclaim_one_per_day_uq ON "LoyaltyStampDayClaim" ("userId", "gymId", "businessDate")
    WHERE active AND "userId" IS NOT NULL`);
  // The earn a reverse or restore entry belongs to (reverse → earn|restore; restore → reverse → ...).
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_root_earn(entry_id text) RETURNS text AS $$
    DECLARE cur record; guard int := 0;
    BEGIN
      SELECT * INTO cur FROM "LoyaltyStampEntry" WHERE id = entry_id;
      WHILE cur.id IS NOT NULL AND cur."entryType" <> 'earn' AND guard < 200 LOOP
        guard := guard + 1;
        IF cur."entryType" = 'reverse' THEN SELECT * INTO cur FROM "LoyaltyStampEntry" WHERE id = cur."reversesEntryId";
        ELSIF cur."entryType" = 'restore' THEN SELECT * INTO cur FROM "LoyaltyStampEntry" WHERE id = cur."restoresEntryId";
        ELSE RETURN NULL; END IF;
      END LOOP;
      IF cur."entryType" = 'earn' THEN RETURN cur.id; END IF;
      RETURN NULL;
    END;
  $$ LANGUAGE plpgsql STABLE`);
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_stamp_day_claim() RETURNS trigger AS $$
    DECLARE root text;
    BEGIN
      IF NEW."entryType" = 'earn' THEN
        INSERT INTO "LoyaltyStampDayClaim" ("earnEntryId", "userId", "gymId", "campaignId", "businessDate")
          VALUES (NEW.id, NEW."userId", NEW."gymId", NEW."campaignId", NEW."businessDate");
      ELSIF NEW."entryType" IN ('reverse', 'restore') THEN
        root := loyalty_root_earn(NEW.id);
        IF root IS NULL THEN RAISE EXCEPTION 'LoyaltyStampEntry: % has no earn to follow', NEW.id USING ERRCODE = 'P0001'; END IF;
        UPDATE "LoyaltyStampDayClaim" SET active = (NEW."entryType" = 'restore'), "updatedAt" = now() WHERE "earnEntryId" = root;
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltystampentry_day_claim AFTER INSERT ON "LoyaltyStampEntry" FOR EACH ROW EXECUTE FUNCTION loyalty_stamp_day_claim()`);
  // Existing ledger rows (none in practice): claim their days now so the invariant holds from the first moment.
  await knex.raw(`INSERT INTO "LoyaltyStampDayClaim" ("earnEntryId", "userId", "gymId", "campaignId", "businessDate", active)
    SELECT e.id, e."userId", e."gymId", e."campaignId", e."businessDate",
      (SELECT coalesce(sum(x.delta), 0) FROM "LoyaltyStampEntry" x WHERE loyalty_root_earn(x.id) = e.id AND x."entryType" <> 'adjust') > 0
    FROM "LoyaltyStampEntry" e WHERE e."entryType" = 'earn'`);

  // Claims change only through the ledger trigger above.
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_day_claim_guard() RETURNS trigger AS $$
    BEGIN
      -- Writes come only from the ledger trigger or the anonymising ON DELETE SET NULL of userId (both depth ≥ 2).
      IF TG_OP = 'DELETE' OR pg_trigger_depth() < 2 THEN
        RAISE EXCEPTION 'LoyaltyStampDayClaim rows follow the stamp ledger and are not written directly' USING ERRCODE = 'P0001';
      END IF;
      IF TG_OP = 'INSERT' THEN RETURN NEW; END IF;
      IF NEW."earnEntryId" <> OLD."earnEntryId" OR NEW."gymId" <> OLD."gymId" OR NEW."businessDate" <> OLD."businessDate" OR NEW."campaignId" <> OLD."campaignId" THEN
        RAISE EXCEPTION 'LoyaltyStampDayClaim: only the active flag changes' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltystampdayclaim_guard BEFORE INSERT OR UPDATE OR DELETE ON "LoyaltyStampDayClaim" FOR EACH ROW EXECUTE FUNCTION loyalty_day_claim_guard()`);
  // ── LoyaltyRedemptionInterruption (D-R17, D-R18) ──────────────────────────
  await knex.schema.createTable('LoyaltyRedemptionInterruption', (t) => {
    t.text('id').primary();
    t.text('scope').notNullable();
    t.text('gymId');
    t.text('campaignId').references('id').inTable('LoyaltyCampaign').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('rewardId').references('id').inTable('LoyaltyReward').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('cause').notNullable();
    t.text('holdKind');
    ts(t, 'startedAt', false);
    ts(t, 'endedAt');
    t.text('openedBy').notNullable();
    t.text('closedBy');
    t.text('reason');
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    ts(t, 'updatedAt', false).defaultTo(knex.fn.now());
    t.index(['scope', 'endedAt']);
    t.index(['campaignId', 'startedAt']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyRedemptionInterruption"
    ADD CONSTRAINT loyaltyinterruption_scope_check CHECK (scope IN (${list(SCOPES)})),
    ADD CONSTRAINT loyaltyinterruption_cause_check CHECK (cause IN (${list(CAUSES)})),
    ADD CONSTRAINT loyaltyinterruption_hold_kind_check CHECK ("holdKind" IS NULL OR "holdKind" IN (${list(HOLD_KINDS)})),
    ADD CONSTRAINT loyaltyinterruption_target_check CHECK (
      (scope = 'global' AND "gymId" IS NULL AND "campaignId" IS NULL AND "rewardId" IS NULL)
      OR (scope = 'gym' AND "gymId" IS NOT NULL AND "campaignId" IS NULL AND "rewardId" IS NULL)
      OR (scope = 'campaign' AND "campaignId" IS NOT NULL AND "rewardId" IS NULL)
      OR (scope = 'reward' AND "rewardId" IS NOT NULL)),
    ADD CONSTRAINT loyaltyinterruption_period_check CHECK ("endedAt" IS NULL OR "endedAt" >= "startedAt"),
    ADD CONSTRAINT loyaltyinterruption_closed_check CHECK (("endedAt" IS NULL) = ("closedBy" IS NULL))`);
  await knex.raw(`CREATE UNIQUE INDEX loyaltyinterruption_one_open_uq ON "LoyaltyRedemptionInterruption"
    (scope, cause, coalesce("gymId", ''), coalesce("campaignId", ''), coalesce("rewardId", '')) WHERE "endedAt" IS NULL`);
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_interruption_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'LoyaltyRedemptionInterruption rows are history and never deleted' USING ERRCODE = 'P0001'; END IF;
      IF OLD."endedAt" IS NOT NULL THEN RAISE EXCEPTION 'LoyaltyRedemptionInterruption: a closed period never changes' USING ERRCODE = 'P0001'; END IF;
      IF (to_jsonb(NEW) - ARRAY['endedAt', 'closedBy', 'updatedAt']) <> (to_jsonb(OLD) - ARRAY['endedAt', 'closedBy', 'updatedAt']) THEN
        RAISE EXCEPTION 'LoyaltyRedemptionInterruption: only closing a period is allowed' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltyinterruption_guard BEFORE UPDATE OR DELETE ON "LoyaltyRedemptionInterruption" FOR EACH ROW EXECUTE FUNCTION loyalty_interruption_guard()`);

  // ── LoyaltyRewardExpiryAdjustment (D-R17 audit) ──────────────────────────
  await knex.schema.createTable('LoyaltyRewardExpiryAdjustment', (t) => {
    t.text('id').primary();
    t.text('rewardId').notNullable().references('id').inTable('LoyaltyReward').onDelete('RESTRICT').onUpdate('CASCADE');
    ts(t, 'previousExpiresAt', false);
    ts(t, 'newExpiresAt', false);
    t.jsonb('basis').notNullable();      // the merged interruption periods the new expiry was computed from
    t.text('basisKey').notNullable();    // a stable digest of basis: the same basis can never be applied twice
    t.text('actorId').notNullable();
    t.text('reason');
    ts(t, 'at', false).defaultTo(knex.fn.now());
    t.unique(['rewardId', 'basisKey']);
    t.index(['rewardId', 'at']);
  });

  // ── LoyaltyEnrolmentAttempt (D-R20 reporting) ────────────────────────────
  await knex.schema.createTable('LoyaltyEnrolmentAttempt', (t) => {
    t.text('id').primary();
    t.text('campaignId').notNullable().references('id').inTable('LoyaltyCampaign').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('userId').references('id').inTable('User').onDelete('SET NULL').onUpdate('CASCADE');
    t.text('outcome').notNullable();
    t.text('enrolmentId');
    t.text('idempotencyKey');
    ts(t, 'at', false).defaultTo(knex.fn.now());
    t.unique(['idempotencyKey']);
    t.index(['campaignId', 'outcome', 'at']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyEnrolmentAttempt"
    ADD CONSTRAINT loyaltyenrolmentattempt_outcome_check CHECK (outcome IN (${list(ATTEMPT_OUTCOMES)})),
    ADD CONSTRAINT loyaltyenrolmentattempt_enrolled_check CHECK ((outcome = 'enrolled') = ("enrolmentId" IS NOT NULL))`);

  for (const table of APPEND_ONLY) {
    const slug = table.toLowerCase();
    await knex.raw(`CREATE TRIGGER ${slug}_no_update BEFORE UPDATE OR DELETE ON "${table}" FOR EACH ROW EXECUTE FUNCTION loyalty_append_only()`);
    await knex.raw(`CREATE TRIGGER ${slug}_no_truncate BEFORE TRUNCATE ON "${table}" FOR EACH STATEMENT EXECUTE FUNCTION loyalty_append_only()`);
  }
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const count = async (sql) => (await knex.raw(sql)).rows[0].n;
  const checks = [
    ...['LoyaltyCampaign', 'LoyaltyCampaignTerms', 'LoyaltyEnrolment', 'LoyaltyReward', 'LoyaltyRewardReview', 'LoyaltyStampEntry',
      'LoyaltyRedemptionAttempt', 'LoyaltyReconcileRun', ...NEW_TABLES].map(t => [t, `SELECT count(*)::int AS n FROM "${t}"`]),
    ['LoyaltyEvent (M2 rows)', `SELECT count(*)::int AS n FROM "LoyaltyEvent" WHERE "entityType" NOT IN (${list(M1_EVENT_ENTITIES)}) OR "termsId" IS NOT NULL OR "requestId" IS NOT NULL`],
  ];
  for (const [label, sql] of checks) {
    const n = await count(sql);
    if (n) throw new Error(`loyalty-campaign-management down fails closed: ${n} ${label} row(s) exist; Loyalty history is never dropped by a rollback`);
  }
  for (const table of NEW_TABLES) await knex.schema.dropTableIfExists(table);
  await knex.raw('DROP TRIGGER IF EXISTS loyaltystampentry_day_claim ON "LoyaltyStampEntry"');
  await knex.raw('DROP TRIGGER IF EXISTS loyaltycampaign_guard ON "LoyaltyCampaign"');
  await knex.raw('DROP TRIGGER IF EXISTS loyaltyreward_release_guard ON "LoyaltyReward"');
  for (const fn of ['loyalty_stamp_day_claim()', 'loyalty_root_earn(text)', 'loyalty_day_claim_guard()', 'loyalty_interruption_guard()',
    'loyalty_campaign_guard()', 'loyalty_reward_release_guard()']) {
    await knex.raw(`DROP FUNCTION IF EXISTS ${fn}`);
  }
  await knex.raw(`ALTER TABLE "LoyaltyEvent" DROP CONSTRAINT loyaltyevent_entity_check,
    ADD CONSTRAINT loyaltyevent_entity_check CHECK ("entityType" IN (${list(M1_EVENT_ENTITIES)}))`);
  await knex.schema.alterTable('LoyaltyEvent', (t) => { t.dropIndex(['campaignId', 'at']); t.dropColumn('termsId'); t.dropColumn('requestId'); });
  await knex.raw('ALTER TABLE "LoyaltyReconcileRun" DROP CONSTRAINT loyaltyreconcilerun_finalisable_check');
  await knex.schema.alterTable('LoyaltyReconcileRun', (t) => { t.dropColumn('finalisable'); t.dropColumn('openItems'); });
  await knex.raw('ALTER TABLE "LoyaltyReward" DROP CONSTRAINT loyaltyreward_original_expiry_check');
  await knex.schema.alterTable('LoyaltyReward', (t) => { t.dropColumn('originalExpiresAt'); });
  await knex.raw('ALTER TABLE "LoyaltyCampaignTerms" DROP CONSTRAINT loyaltycampaignterms_self_approval_check');
  await knex.schema.alterTable('LoyaltyCampaignTerms', (t) => { t.dropColumn('submittedBy'); t.dropColumn('proposedEndsAt'); });
  await termsGuard(knex, M1_TERMS_FREE);
  await knex.raw(`ALTER TABLE "LoyaltyCampaign" DROP CONSTRAINT loyaltycampaign_status_check,
    DROP CONSTRAINT loyaltycampaign_hold_kind_check, DROP CONSTRAINT loyaltycampaign_hold_kind_paused_check,
    DROP CONSTRAINT loyaltycampaign_hold_kind_holder_check, DROP CONSTRAINT loyaltycampaign_end_reason_check,
    DROP CONSTRAINT loyaltycampaign_closing_check, DROP CONSTRAINT loyaltycampaign_final_check,
    ADD CONSTRAINT loyaltycampaign_status_check CHECK (status IN (${list(CAMPAIGN_STATUSES.filter(s => s !== 'closing'))}))`);
  await knex.schema.alterTable('LoyaltyCampaign', (t) => {
    t.dropColumn('holdKind'); t.dropColumn('attendanceCutoffAt'); t.dropColumn('finalisedAt'); t.dropColumn('finaliseRunId');
  });
  await campaignGraph(knex, M1.GRAPHS.CAMPAIGN_MOVES);
};

exports.GRAPHS = { CAMPAIGN_MOVES, ENROLMENT_MOVES, REWARD_MOVES, REVIEW_MOVES };
exports.HOLD_KINDS = HOLD_KINDS;
exports.NEW_TABLES = NEW_TABLES;
exports.TABLES = [...NEW_TABLES, ...M1.TABLES];
