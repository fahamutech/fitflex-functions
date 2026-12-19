// FitFlex Rewards (internal name: Loyalty) · M3 — member enrolment and automatic stamp allocation.
// Owner instructions 2026-12-18 (M3/M4, D-R21..D-R25). docs/loyalty-m3-enrolment-stamps.md describes every change.
//
// DORMANT: only routes behind LOYALTY + LOYALTY_ENROLMENT and the stamp processor behind LOYALTY + LOYALTY_STAMPS use
// what this adds. Nothing here writes Checkin, Subscription, Payment, settlement or billing tables.
//
// What changes (each has a spec in specs/loyalty-m3-schema.specs.mjs):
//   NEW LoyaltyAvailabilityPeriod  (D-R23) the authoritative, admin-recorded history of business availability: an
//                                  intentional programme or gym disablement (visits never qualify), a technical outage
//                                  or a stamp-processing interruption (visits stay eligible), or a period whose
//                                  availability is not known (visits go to reconciliation, never auto-awarded or
//                                  rejected). It does not depend on the processor running or on the env switches.
//                                  Rows are never deleted; a period is closed once, or voided (entered in error) once.
//   NEW LoyaltyCompletion          (M3C) one row per enrolment that reached its stamp target: the durable handoff to
//                                  M6 issuance. pending_issuance ⇄ revoked (a reversal took it below the target, a
//                                  restore brought it back), pending_issuance → issued (M6). Its reservation can never
//                                  be released while it is pending_issuance.
//   NEW LoyaltyReconcileItem       (D-R23 rule 6, D-R25, M4B) an unresolved case for investigation: uncertain
//                                  availability, a reinstatement whose day another visit claimed, a correction after
//                                  finalisation, a reversal behind a redeemed reward, a fraud removal, a failed reaction.
//                                  One open item per dedupe key; resolved items never change.
//   LoyaltyEnrolment               + periodNo (assigned by trigger), previousEnrolmentId, idempotencyKey, terms and
//                                  consent acceptance times, withdrawal acknowledgement, removal kind and actor (D-R22).
//   LoyaltyStampEntry              + via (realtime | reconcile | admin_replay) and runId, for tracing.
//   LoyaltyEnrolmentAttempt        + reason; the outcome list grows to the member eligibility reasons.
//   LoyaltyEvent                   + entity types availability, completion, item.
//   LoyaltyReward                  release guard: a reservation behind a pending completion is never released (M3C).
//
// Down refuses while any M3 row exists (fail closed), then restores the M2 definitions exactly.

const M2 = require('./20270317090000-loyalty-campaign-management.cjs');

const list = values => values.map(v => `'${v}'`).join(', ');

const AVAILABILITY_KINDS = Object.freeze({
  programme_disabled: 'disqualify',     // FitFlex intentionally switched the programme off
  gym_disabled: 'disqualify',           // FitFlex intentionally switched Loyalty off at one gym
  technical_outage: 'eligible',         // Loyalty (or the platform) was down: visits still count once processed
  processing_interruption: 'eligible',  // stamp processing was paused: visits still count once processed
  operational_recovery: 'eligible',     // a recovery window (replays, backfill of reactions): visits still count
  availability_unknown: 'uncertain',    // nobody can say: every visit in it becomes a reconciliation item
});
const KINDS = Object.keys(AVAILABILITY_KINDS);
const COMPLETION_STATUSES = ['pending_issuance', 'revoked', 'issued'];
const COMPLETION_MOVES = [['pending_issuance', 'revoked'], ['revoked', 'pending_issuance'], ['pending_issuance', 'issued']];
const ITEM_KINDS = ['uncertain_availability', 'reaction_failed', 'reinstate_conflict', 'post_final_correction', 'redeemed_reward_reversal',
  'inventory_mismatch', 'missing_stamp', 'fraud_investigation', 'stale_reconciliation', 'processing_failure',
  'completion_without_reservation'];
const ITEM_RESOLUTIONS = ['stamp_allocated', 'no_stamp', 'dismissed', 'member_claim_upheld', 'release_reservation', 'keep_reservation', 'corrected'];
const REMOVAL_KINDS = ['administrative', 'suspected_fraud'];
const VIA = ['realtime', 'reconcile', 'admin_replay'];
const M2_ATTEMPT_OUTCOMES = ['enrolled', 'capacity_full', 'not_eligible', 'campaign_not_open', 'already_enrolled', 'gym_unavailable', 'disabled'];
const ATTEMPT_OUTCOMES = [...M2_ATTEMPT_OUTCOMES, 'terms_changed', 'already_rewarded', 'membership_required', 'membership_expired',
  'category_excluded', 'campaign_paused', 'campaign_expired', 'programme_unavailable', 'administrative_restriction', 'card_completed'];
const M2_EVENT_ENTITIES = ['enablement', 'campaign', 'terms', 'enrolment', 'reward', 'review', 'interruption', 'platform', 'lifecycle'];
const EVENT_ENTITIES = [...M2_EVENT_ENTITIES, 'availability', 'completion', 'item'];
const NEW_TABLES = ['LoyaltyReconcileItem', 'LoyaltyCompletion', 'LoyaltyAvailabilityPeriod'];

async function releaseGuard(knex, withCompletion) {
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_reward_release_guard() RETURNS trigger AS $$
    DECLARE c record;
    BEGIN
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
      ${withCompletion ? `-- M3C: a member who reached the target keeps the reservation until M6 issues it (whatever the reason).
      IF NEW.status = 'released' AND OLD.status <> 'released'
         AND EXISTS (SELECT 1 FROM "LoyaltyCompletion" x WHERE x."enrolmentId" = NEW."enrolmentId" AND x.status = 'pending_issuance') THEN
        RAISE EXCEPTION 'LoyaltyReward: a completed card''s reservation is never released' USING ERRCODE = 'P0001';
      END IF;` : ''}
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
}

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  const ts = (t, name, nullable = true) => { const c = t.timestamp(name, { precision: 3 }); if (!nullable) c.notNullable(); return c; };

  // ── LoyaltyAvailabilityPeriod (D-R23) ───────────────────────────────────────
  await knex.schema.createTable('LoyaltyAvailabilityPeriod', (t) => {
    t.text('id').primary();
    t.text('scope').notNullable();                // programme | gym
    t.text('gymId').references('id').inTable('Gym').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('kind').notNullable();
    t.text('effect').notNullable();               // follows kind (CHECK): disqualify | eligible | uncertain
    ts(t, 'startedAt', false);
    ts(t, 'endedAt');
    ts(t, 'recordedAt', false).defaultTo(knex.fn.now());   // when FitFlex recorded it (may be after startedAt)
    t.text('openedBy').notNullable();
    t.text('closedBy');
    t.text('reason').notNullable();
    ts(t, 'voidedAt');
    t.text('voidedBy');
    t.text('voidReason');
    t.text('requestId');
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    ts(t, 'updatedAt', false).defaultTo(knex.fn.now());
    t.index(['scope', 'startedAt']);
    t.index(['gymId', 'startedAt']);
  });
  const effectCase = KINDS.map(k => `WHEN '${k}' THEN '${AVAILABILITY_KINDS[k]}'`).join(' ');
  await knex.raw(`ALTER TABLE "LoyaltyAvailabilityPeriod"
    ADD CONSTRAINT loyaltyavailability_scope_check CHECK ((scope = 'programme' AND "gymId" IS NULL) OR (scope = 'gym' AND "gymId" IS NOT NULL)),
    ADD CONSTRAINT loyaltyavailability_kind_check CHECK (kind IN (${list(KINDS)})),
    ADD CONSTRAINT loyaltyavailability_effect_check CHECK (effect = CASE kind ${effectCase} END),
    ADD CONSTRAINT loyaltyavailability_gym_kind_check CHECK (kind <> 'gym_disabled' OR scope = 'gym'),
    ADD CONSTRAINT loyaltyavailability_programme_kind_check CHECK (kind <> 'programme_disabled' OR scope = 'programme'),
    ADD CONSTRAINT loyaltyavailability_period_check CHECK ("endedAt" IS NULL OR "endedAt" > "startedAt"),
    ADD CONSTRAINT loyaltyavailability_closed_check CHECK (("endedAt" IS NULL) = ("closedBy" IS NULL)),
    ADD CONSTRAINT loyaltyavailability_reason_check CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
    ADD CONSTRAINT loyaltyavailability_void_check CHECK (("voidedAt" IS NULL) = ("voidedBy" IS NULL) AND ("voidedAt" IS NULL) = ("voidReason" IS NULL))`);
  await knex.raw(`CREATE UNIQUE INDEX loyaltyavailability_one_open_uq ON "LoyaltyAvailabilityPeriod" (scope, coalesce("gymId", ''), kind)
    WHERE "endedAt" IS NULL AND "voidedAt" IS NULL`);
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_availability_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'LoyaltyAvailabilityPeriod rows are history and never deleted' USING ERRCODE = 'P0001'; END IF;
      IF OLD."voidedAt" IS NOT NULL THEN RAISE EXCEPTION 'LoyaltyAvailabilityPeriod: a voided period never changes' USING ERRCODE = 'P0001'; END IF;
      IF (to_jsonb(NEW) - ARRAY['endedAt', 'closedBy', 'voidedAt', 'voidedBy', 'voidReason', 'updatedAt'])
         <> (to_jsonb(OLD) - ARRAY['endedAt', 'closedBy', 'voidedAt', 'voidedBy', 'voidReason', 'updatedAt']) THEN
        RAISE EXCEPTION 'LoyaltyAvailabilityPeriod: only closing or voiding a period is allowed' USING ERRCODE = 'P0001';
      END IF;
      IF OLD."endedAt" IS NOT NULL AND (NEW."endedAt" IS DISTINCT FROM OLD."endedAt" OR NEW."closedBy" IS DISTINCT FROM OLD."closedBy") THEN
        RAISE EXCEPTION 'LoyaltyAvailabilityPeriod: a closed period keeps its end' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltyavailability_guard BEFORE UPDATE OR DELETE ON "LoyaltyAvailabilityPeriod" FOR EACH ROW EXECUTE FUNCTION loyalty_availability_guard()`);
  await knex.raw(`CREATE TRIGGER loyaltyavailability_no_truncate BEFORE TRUNCATE ON "LoyaltyAvailabilityPeriod" FOR EACH STATEMENT EXECUTE FUNCTION loyalty_append_only()`);

  // ── LoyaltyEnrolment (D-R22) ────────────────────────────────────────────────
  await knex.schema.alterTable('LoyaltyEnrolment', (t) => {
    t.integer('periodNo');
    t.text('previousEnrolmentId').references('id').inTable('LoyaltyEnrolment').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('idempotencyKey');
    ts(t, 'termsAcceptedAt');
    ts(t, 'consentAcceptedAt');
    ts(t, 'withdrawalAcknowledgedAt');
    t.text('removalKind');
    t.text('removedBy');
    t.unique(['idempotencyKey']);
  });
  // Existing rows (none in practice) are numbered in joining order; new rows get the next number by trigger.
  await knex.raw(`UPDATE "LoyaltyEnrolment" e SET "periodNo" = s.n FROM (
      SELECT id, row_number() OVER (PARTITION BY "campaignId", "userId" ORDER BY "joinedAt", id) AS n FROM "LoyaltyEnrolment") s WHERE s.id = e.id`);
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_enrolment_period() RETURNS trigger AS $$
    BEGIN
      IF NEW."periodNo" IS NULL THEN
        SELECT coalesce(max("periodNo"), 0) + 1 INTO NEW."periodNo" FROM "LoyaltyEnrolment"
          WHERE "campaignId" = NEW."campaignId" AND "userId" IS NOT DISTINCT FROM NEW."userId";
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltyenrolment_period BEFORE INSERT ON "LoyaltyEnrolment" FOR EACH ROW EXECUTE FUNCTION loyalty_enrolment_period()`);
  await knex.raw(`ALTER TABLE "LoyaltyEnrolment" ALTER COLUMN "periodNo" SET NOT NULL,
    ADD CONSTRAINT loyaltyenrolment_period_no_check CHECK ("periodNo" >= 1),
    ADD CONSTRAINT loyaltyenrolment_removal_kind_check CHECK ("removalKind" IS NULL OR ("removalKind" IN (${list(REMOVAL_KINDS)}) AND status = 'removed' AND "removedBy" IS NOT NULL))`);
  await knex.raw(`CREATE UNIQUE INDEX loyaltyenrolment_period_uq ON "LoyaltyEnrolment" ("campaignId", "userId", "periodNo") WHERE "userId" IS NOT NULL`);

  // ── LoyaltyStampEntry ───────────────────────────────────────────────────────
  await knex.schema.alterTable('LoyaltyStampEntry', (t) => { t.text('via'); t.text('runId'); });
  await knex.raw(`ALTER TABLE "LoyaltyStampEntry" ADD CONSTRAINT loyaltystampentry_via_check CHECK (via IS NULL OR via IN (${list(VIA)}))`);

  // ── LoyaltyCompletion (M3C) ─────────────────────────────────────────────────
  await knex.schema.createTable('LoyaltyCompletion', (t) => {
    t.text('enrolmentId').primary().references('id').inTable('LoyaltyEnrolment').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('campaignId').notNullable().references('id').inTable('LoyaltyCampaign').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('rewardId').notNullable().references('id').inTable('LoyaltyReward').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('userId').references('id').inTable('User').onDelete('SET NULL').onUpdate('CASCADE');
    t.text('gymId').notNullable();
    t.text('termsId').notNullable().references('id').inTable('LoyaltyCampaignTerms').onDelete('RESTRICT').onUpdate('CASCADE');
    t.integer('stampsRequired').notNullable();
    t.integer('stampsAtCompletion').notNullable();
    t.text('status').notNullable().defaultTo('pending_issuance');
    ts(t, 'completedAt', false);                  // the first time the target was reached (never changes)
    ts(t, 'qualifyingVisitAt', false);            // the visit that reached it
    ts(t, 'revokedAt');
    t.text('revokedReason');
    ts(t, 'reinstatedAt');
    ts(t, 'issuedAt');
    t.integer('version').notNullable().defaultTo(1);
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    ts(t, 'updatedAt', false).defaultTo(knex.fn.now());
    t.unique(['rewardId']);
    t.index(['campaignId', 'status']);
    t.index(['userId']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyCompletion"
    ADD CONSTRAINT loyaltycompletion_status_check CHECK (status IN (${list(COMPLETION_STATUSES)})),
    ADD CONSTRAINT loyaltycompletion_target_check CHECK ("stampsAtCompletion" >= "stampsRequired" AND "stampsRequired" >= 2),
    ADD CONSTRAINT loyaltycompletion_revoked_check CHECK ((status = 'revoked') <= ("revokedAt" IS NOT NULL AND "revokedReason" IS NOT NULL)),
    ADD CONSTRAINT loyaltycompletion_issued_check CHECK ((status = 'issued') = ("issuedAt" IS NOT NULL))`);
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_completion_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'LoyaltyCompletion rows are never deleted' USING ERRCODE = 'P0001'; END IF;
      IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'pending_issuance' THEN RAISE EXCEPTION 'LoyaltyCompletion: a new row starts as pending_issuance' USING ERRCODE = 'P0001'; END IF;
        RETURN NEW;
      END IF;
      IF NEW.status IS DISTINCT FROM OLD.status AND (OLD.status, NEW.status) NOT IN (${COMPLETION_MOVES.map(([a, b]) => `('${a}','${b}')`).join(', ')}) THEN
        RAISE EXCEPTION 'LoyaltyCompletion: status % → % is not allowed', OLD.status, NEW.status USING ERRCODE = 'P0001';
      END IF;
      IF NEW."enrolmentId" <> OLD."enrolmentId" OR NEW."rewardId" <> OLD."rewardId" OR NEW."campaignId" <> OLD."campaignId"
         OR NEW."termsId" <> OLD."termsId" OR NEW."completedAt" <> OLD."completedAt" OR NEW."stampsRequired" <> OLD."stampsRequired" THEN
        RAISE EXCEPTION 'LoyaltyCompletion: the completion record keeps its enrolment, reward, terms and first completion time' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltycompletion_guard BEFORE INSERT OR UPDATE OR DELETE ON "LoyaltyCompletion" FOR EACH ROW EXECUTE FUNCTION loyalty_completion_guard()`);

  // ── LoyaltyReconcileItem ────────────────────────────────────────────────────
  await knex.schema.createTable('LoyaltyReconcileItem', (t) => {
    t.text('id').primary();
    t.text('kind').notNullable();
    t.text('status').notNullable().defaultTo('open');
    t.text('dedupeKey').notNullable();
    t.text('campaignId').references('id').inTable('LoyaltyCampaign').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('gymId');
    t.text('checkinId');
    t.text('enrolmentId').references('id').inTable('LoyaltyEnrolment').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('rewardId').references('id').inTable('LoyaltyReward').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('userId').references('id').inTable('User').onDelete('SET NULL').onUpdate('CASCADE');
    t.jsonb('detail');
    t.text('openedBy').notNullable();
    t.text('runId');
    ts(t, 'openedAt', false).defaultTo(knex.fn.now());
    // Investigation milestones (D-R28): facts for escalation targets and the M8 dashboards. Each is set once.
    for (const step of ['investigationStarted', 'escalated', 'seniorReviewed']) { ts(t, `${step}At`); t.text(`${step}By`); }
    t.text('resolution');
    t.text('resolvedBy');
    ts(t, 'resolvedAt');
    t.text('resolutionReason');
    ts(t, 'updatedAt', false).defaultTo(knex.fn.now());
    t.index(['status', 'kind', 'openedAt']);
    t.index(['campaignId', 'status']);
    t.index(['checkinId']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyReconcileItem"
    ADD CONSTRAINT loyaltyreconcileitem_kind_check CHECK (kind IN (${list(ITEM_KINDS)})),
    ADD CONSTRAINT loyaltyreconcileitem_status_check CHECK (status IN ('open', 'resolved')),
    ADD CONSTRAINT loyaltyreconcileitem_resolution_check CHECK (resolution IS NULL OR resolution IN (${list(ITEM_RESOLUTIONS)})),
    ADD CONSTRAINT loyaltyreconcileitem_resolved_check CHECK ((status = 'resolved') = (resolution IS NOT NULL AND "resolvedBy" IS NOT NULL
      AND "resolvedAt" IS NOT NULL AND length(btrim(coalesce("resolutionReason", ''))) >= 3)),
    ADD CONSTRAINT loyaltyreconcileitem_steps_check CHECK (("investigationStartedAt" IS NULL) = ("investigationStartedBy" IS NULL)
      AND ("escalatedAt" IS NULL) = ("escalatedBy" IS NULL) AND ("seniorReviewedAt" IS NULL) = ("seniorReviewedBy" IS NULL))`);
  await knex.raw(`CREATE UNIQUE INDEX loyaltyreconcileitem_one_open_uq ON "LoyaltyReconcileItem" ("dedupeKey") WHERE status = 'open'`);
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_item_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'LoyaltyReconcileItem rows are history and never deleted' USING ERRCODE = 'P0001'; END IF;
      IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'open' THEN RAISE EXCEPTION 'LoyaltyReconcileItem: a new item starts open' USING ERRCODE = 'P0001'; END IF;
        RETURN NEW;
      END IF;
      IF OLD.status = 'resolved' THEN RAISE EXCEPTION 'LoyaltyReconcileItem: a resolved item never changes' USING ERRCODE = 'P0001'; END IF;
      IF (to_jsonb(NEW) - ARRAY['status', 'resolution', 'resolvedBy', 'resolvedAt', 'resolutionReason', 'updatedAt', 'userId',
            'investigationStartedAt', 'investigationStartedBy', 'escalatedAt', 'escalatedBy', 'seniorReviewedAt', 'seniorReviewedBy'])
         <> (to_jsonb(OLD) - ARRAY['status', 'resolution', 'resolvedBy', 'resolvedAt', 'resolutionReason', 'updatedAt', 'userId',
            'investigationStartedAt', 'investigationStartedBy', 'escalatedAt', 'escalatedBy', 'seniorReviewedAt', 'seniorReviewedBy']) THEN
        RAISE EXCEPTION 'LoyaltyReconcileItem: only resolving an item or recording an investigation step is allowed' USING ERRCODE = 'P0001';
      END IF;
      IF (OLD."investigationStartedAt" IS NOT NULL AND (NEW."investigationStartedAt", NEW."investigationStartedBy") IS DISTINCT FROM (OLD."investigationStartedAt", OLD."investigationStartedBy"))
         OR (OLD."escalatedAt" IS NOT NULL AND (NEW."escalatedAt", NEW."escalatedBy") IS DISTINCT FROM (OLD."escalatedAt", OLD."escalatedBy"))
         OR (OLD."seniorReviewedAt" IS NOT NULL AND (NEW."seniorReviewedAt", NEW."seniorReviewedBy") IS DISTINCT FROM (OLD."seniorReviewedAt", OLD."seniorReviewedBy")) THEN
        RAISE EXCEPTION 'LoyaltyReconcileItem: a recorded investigation step never changes' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltyreconcileitem_guard BEFORE INSERT OR UPDATE OR DELETE ON "LoyaltyReconcileItem" FOR EACH ROW EXECUTE FUNCTION loyalty_item_guard()`);

  // ── LoyaltyEnrolmentAttempt, LoyaltyEvent ──────────────────────────────────
  await knex.schema.alterTable('LoyaltyEnrolmentAttempt', (t) => { t.text('reason'); });
  await knex.raw(`ALTER TABLE "LoyaltyEnrolmentAttempt" DROP CONSTRAINT loyaltyenrolmentattempt_outcome_check,
    ADD CONSTRAINT loyaltyenrolmentattempt_outcome_check CHECK (outcome IN (${list(ATTEMPT_OUTCOMES)}))`);
  await knex.raw(`ALTER TABLE "LoyaltyEvent" DROP CONSTRAINT loyaltyevent_entity_check,
    ADD CONSTRAINT loyaltyevent_entity_check CHECK ("entityType" IN (${list(EVENT_ENTITIES)}))`);

  // ── LoyaltyReward: a completed card keeps its reservation ───────────────────
  await releaseGuard(knex, true);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  const count = async (sql) => (await knex.raw(sql)).rows[0].n;
  const checks = [
    ...NEW_TABLES.map(t => [t, `SELECT count(*)::int AS n FROM "${t}"`]),
    ['LoyaltyEnrolment (M3 fields)', `SELECT count(*)::int AS n FROM "LoyaltyEnrolment" WHERE "idempotencyKey" IS NOT NULL OR "removalKind" IS NOT NULL OR "previousEnrolmentId" IS NOT NULL OR "termsAcceptedAt" IS NOT NULL`],
    ['LoyaltyStampEntry (M3 fields)', `SELECT count(*)::int AS n FROM "LoyaltyStampEntry" WHERE via IS NOT NULL OR "runId" IS NOT NULL`],
    ['LoyaltyEnrolmentAttempt (M3 outcomes)', `SELECT count(*)::int AS n FROM "LoyaltyEnrolmentAttempt" WHERE outcome NOT IN (${list(M2_ATTEMPT_OUTCOMES)}) OR reason IS NOT NULL`],
    ['LoyaltyEvent (M3 rows)', `SELECT count(*)::int AS n FROM "LoyaltyEvent" WHERE "entityType" NOT IN (${list(M2_EVENT_ENTITIES)})`],
  ];
  for (const [label, sql] of checks) {
    const n = await count(sql);
    if (n) throw new Error(`loyalty-enrolment-stamps down fails closed: ${n} ${label} row(s) exist; Loyalty history is never dropped by a rollback`);
  }
  await releaseGuard(knex, false);
  for (const table of NEW_TABLES) await knex.schema.dropTableIfExists(table);
  for (const fn of ['loyalty_availability_guard()', 'loyalty_completion_guard()', 'loyalty_item_guard()']) await knex.raw(`DROP FUNCTION IF EXISTS ${fn}`);
  await knex.raw(`ALTER TABLE "LoyaltyEvent" DROP CONSTRAINT loyaltyevent_entity_check,
    ADD CONSTRAINT loyaltyevent_entity_check CHECK ("entityType" IN (${list(M2_EVENT_ENTITIES)}))`);
  await knex.raw(`ALTER TABLE "LoyaltyEnrolmentAttempt" DROP CONSTRAINT loyaltyenrolmentattempt_outcome_check,
    ADD CONSTRAINT loyaltyenrolmentattempt_outcome_check CHECK (outcome IN (${list(M2_ATTEMPT_OUTCOMES)}))`);
  await knex.schema.alterTable('LoyaltyEnrolmentAttempt', (t) => { t.dropColumn('reason'); });
  await knex.raw('ALTER TABLE "LoyaltyStampEntry" DROP CONSTRAINT loyaltystampentry_via_check');
  await knex.schema.alterTable('LoyaltyStampEntry', (t) => { t.dropColumn('via'); t.dropColumn('runId'); });
  await knex.raw('DROP TRIGGER IF EXISTS loyaltyenrolment_period ON "LoyaltyEnrolment"');
  await knex.raw('DROP FUNCTION IF EXISTS loyalty_enrolment_period()');
  await knex.raw('DROP INDEX IF EXISTS loyaltyenrolment_period_uq');
  await knex.raw('ALTER TABLE "LoyaltyEnrolment" DROP CONSTRAINT loyaltyenrolment_period_no_check, DROP CONSTRAINT loyaltyenrolment_removal_kind_check');
  await knex.schema.alterTable('LoyaltyEnrolment', (t) => {
    t.dropUnique(['idempotencyKey']);
    for (const c of ['periodNo', 'previousEnrolmentId', 'idempotencyKey', 'termsAcceptedAt', 'consentAcceptedAt', 'withdrawalAcknowledgedAt', 'removalKind', 'removedBy']) t.dropColumn(c);
  });
};

exports.AVAILABILITY_KINDS = AVAILABILITY_KINDS;
exports.COMPLETION_MOVES = COMPLETION_MOVES;
exports.ITEM_KINDS = ITEM_KINDS;
exports.ITEM_RESOLUTIONS = ITEM_RESOLUTIONS;
exports.NEW_TABLES = NEW_TABLES;
exports.TABLES = [...NEW_TABLES, ...M2.TABLES];
