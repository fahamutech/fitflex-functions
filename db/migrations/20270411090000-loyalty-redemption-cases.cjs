// FitFlex Rewards (internal name Loyalty) · M6b — redemption correction requests, member disputes, FitFlex case decisions
// and appeals (docs/loyalty-m6b-redemption-cases.md; founder decisions D-R52..D-R58, F-M6-5, F-M6-6).
//
// Additive. Builds on the M6a redemption evidence (LoyaltyRedemption, never changed) and its correction record:
//   NEW LoyaltyRedemptionCase            one ACTIVE case per redemption (D-R56); an appeal is its own case linked to the
//                                        rejected one (one appeal per case, D-R55). SLA due times (D-R57) and the
//                                        partner-performance fields M8 reports on (D-R58) live here.
//   NEW LoyaltyRedemptionCaseSubmission  every party's own submission (partner request, member dispute, appeal, more
//                                        information, FitFlex report): source, reason, explanation, evidence references
//                                        and time; immutable.
//   NEW LoyaltyRedemptionCaseNote        FitFlex internal investigation notes; never shown to members or partners.
//   NEW LoyaltyRedemptionCaseAction      the case history (opened, linked, assigned, information requested/received,
//                                        escalated, decided …) with idempotency keys; immutable.
//   LoyaltyRedemptionCorrection gains caseId: an approved decision writes its compensating correction (approved → applied)
//   in the same transaction as the decision (D-R53).
//   LoyaltyEvent entities gain 'case'.
//
// Down refuses while any case row exists (fail closed): case history is never dropped by a rollback.

const OLD_ENTITIES = ['enablement', 'campaign', 'terms', 'enrolment', 'reward', 'review', 'interruption', 'platform', 'lifecycle', 'availability',
  'completion', 'item', 'redemption', 'credential', 'correction', 'redeem_switch'];
const ENTITIES = [...OLD_ENTITIES, 'case'];
const KINDS = ['standard', 'appeal'];
const ORIGINS = ['partner', 'member', 'fitflex'];
const STATUSES = ['open', 'in_review', 'awaiting_information', 'escalated', 'resolved'];
const OUTCOMES = ['correction_approved', 'correction_rejected', 'redemption_upheld', 'appeal_approved', 'appeal_rejected'];
const FAULTS = ['partner', 'member', 'fitflex', 'none', 'undetermined'];
const SUBMISSION_KINDS = ['correction_request', 'dispute', 'appeal', 'information', 'fitflex_report'];
const ROLES = ['owner', 'staff', 'member', 'admin'];
const ACTIONS = ['opened', 'submission_linked', 'assigned', 'unassigned', 'note_added', 'information_requested', 'information_received', 'escalated',
  'senior_review_required', 'decided', 'appeal_opened', 'information_reminded'];
const TABLES = ['LoyaltyRedemptionCaseAction', 'LoyaltyRedemptionCaseNote', 'LoyaltyRedemptionCaseSubmission', 'LoyaltyRedemptionCase'];

const list = values => values.map(v => `'${v}'`).join(', ');

async function immutable(knex, table, fn, what) {
  await knex.raw(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION '${table}: ${what}' USING ERRCODE = 'P0001';
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER ${fn} BEFORE UPDATE OR DELETE ON "${table}" FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
  await knex.raw(`CREATE TRIGGER ${fn}_no_truncate BEFORE TRUNCATE ON "${table}" FOR EACH STATEMENT EXECUTE FUNCTION loyalty_append_only()`);
}

exports.up = async function up(knex) {
  const ts = (t, name, nullable = true) => { const c = t.timestamp(name, { precision: 3 }); if (!nullable) c.notNullable(); return c; };

  await knex.schema.createTable('LoyaltyRedemptionCase', (t) => {
    t.text('id').primary();
    t.text('redemptionId').notNullable().references('id').inTable('LoyaltyRedemption').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('rewardId').notNullable().references('id').inTable('LoyaltyReward').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('reference').notNullable();
    t.text('gymId').notNullable();
    t.text('campaignId').notNullable();
    t.text('userId');
    t.text('kind').notNullable().defaultTo('standard');
    t.text('appealOfCaseId').references('id').inTable('LoyaltyRedemptionCase').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('origin').notNullable();
    t.text('status').notNullable().defaultTo('open');
    t.text('outcome');
    t.text('fault');
    t.text('decidedBy');
    ts(t, 'decidedAt');
    t.text('correctionId');
    t.boolean('late').notNullable().defaultTo(false);
    t.boolean('exceptional').notNullable().defaultTo(false);
    t.text('assignedTo');
    ts(t, 'assignedAt');
    // A4: an outstanding information request is independent of escalation; it ends only when answered or decided.
    t.text('infoRequestedFrom');
    ts(t, 'infoRequestedAt');
    t.text('infoRequestedBy');
    ts(t, 'openedAt', false);
    ts(t, 'acknowledgedAt', false);
    ts(t, 'firstReviewedAt');
    ts(t, 'firstReviewDueAt', false);
    ts(t, 'resolutionDueAt', false);
    ts(t, 'escalationDueAt', false);
    ts(t, 'complexDueAt', false);
    ts(t, 'seniorReviewDueAt', false);
    ts(t, 'escalatedAt');
    t.integer('escalationLevel').notNullable().defaultTo(0);
    ts(t, 'seniorReviewRequiredAt');
    t.integer('version').notNullable().defaultTo(1);
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    ts(t, 'updatedAt', false).defaultTo(knex.fn.now());
    // A5: an underlying decision may have more than one appeal case over time (each party appeals once; one active at a
    // time through loyaltycase_one_active_uq). Enforced per party in the service under the original case's lock.
    t.index(['appealOfCaseId']);
    t.index(['status', 'openedAt']);
    t.index(['gymId', 'openedAt']);
    t.index(['userId', 'openedAt']);
    t.index(['assignedTo', 'status']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyRedemptionCase"
    ADD CONSTRAINT loyaltycase_kind_check CHECK (kind IN (${list(KINDS)})),
    ADD CONSTRAINT loyaltycase_appeal_check CHECK ((kind = 'appeal') = ("appealOfCaseId" IS NOT NULL)),
    ADD CONSTRAINT loyaltycase_origin_check CHECK (origin IN (${list(ORIGINS)})),
    ADD CONSTRAINT loyaltycase_status_check CHECK (status IN (${list(STATUSES)})),
    ADD CONSTRAINT loyaltycase_outcome_check CHECK (outcome IS NULL OR outcome IN (${list(OUTCOMES)})),
    ADD CONSTRAINT loyaltycase_outcome_kind_check CHECK (outcome IS NULL OR (kind = 'appeal') = (outcome IN ('appeal_approved', 'appeal_rejected'))),
    ADD CONSTRAINT loyaltycase_fault_check CHECK (fault IS NULL OR fault IN (${list(FAULTS)})),
    ADD CONSTRAINT loyaltycase_resolved_check CHECK ((status = 'resolved') = (outcome IS NOT NULL AND "decidedBy" IS NOT NULL AND "decidedAt" IS NOT NULL AND fault IS NOT NULL)),
    ADD CONSTRAINT loyaltycase_restored_check CHECK ((outcome IN ('correction_approved', 'appeal_approved')) = ("correctionId" IS NOT NULL)),
    ADD CONSTRAINT loyaltycase_info_check CHECK ((status <> 'awaiting_information' OR "infoRequestedFrom" IS NOT NULL) AND (status <> 'resolved' OR "infoRequestedFrom" IS NULL)),
    ADD CONSTRAINT loyaltycase_info_from_check CHECK ("infoRequestedFrom" IS NULL OR "infoRequestedFrom" IN ('member', 'partner')),
    ADD CONSTRAINT loyaltycase_reference_check CHECK (reference ~ '^FFR-[0-9A-HJ-NP-Z]{6}$')`);
  // D-R56: one active case per redemption; a resolved case stays as history.
  await knex.raw(`CREATE UNIQUE INDEX loyaltycase_one_active_uq ON "LoyaltyRedemptionCase" ("redemptionId") WHERE status <> 'resolved'`);
  // A resolved case is final; the redemption, parties and time opened never change; nothing is deleted.
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_case_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'LoyaltyRedemptionCase: cases are never deleted' USING ERRCODE = 'P0001'; END IF;
      IF OLD.status = 'resolved' THEN RAISE EXCEPTION 'LoyaltyRedemptionCase: a resolved case is history' USING ERRCODE = 'P0001'; END IF;
      IF NEW."redemptionId" IS DISTINCT FROM OLD."redemptionId" OR NEW."rewardId" IS DISTINCT FROM OLD."rewardId" OR NEW.reference IS DISTINCT FROM OLD.reference
         OR NEW."gymId" IS DISTINCT FROM OLD."gymId" OR NEW."userId" IS DISTINCT FROM OLD."userId" OR NEW.kind IS DISTINCT FROM OLD.kind
         OR NEW."appealOfCaseId" IS DISTINCT FROM OLD."appealOfCaseId" OR NEW.origin IS DISTINCT FROM OLD.origin OR NEW."openedAt" IS DISTINCT FROM OLD."openedAt" THEN
        RAISE EXCEPTION 'LoyaltyRedemptionCase: the case keeps its redemption, parties and opening time' USING ERRCODE = 'P0001';
      END IF;
      IF NEW.version <> OLD.version + 1 THEN RAISE EXCEPTION 'LoyaltyRedemptionCase: every change moves the version by one' USING ERRCODE = 'P0001'; END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltycase_guard BEFORE UPDATE OR DELETE ON "LoyaltyRedemptionCase" FOR EACH ROW EXECUTE FUNCTION loyalty_case_guard()`);
  await knex.raw(`CREATE TRIGGER loyaltycase_no_truncate BEFORE TRUNCATE ON "LoyaltyRedemptionCase" FOR EACH STATEMENT EXECUTE FUNCTION loyalty_append_only()`);

  await knex.schema.createTable('LoyaltyRedemptionCaseSubmission', (t) => {
    t.text('id').primary();
    t.text('caseId').notNullable().references('id').inTable('LoyaltyRedemptionCase').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('source').notNullable();
    t.text('kind').notNullable();
    t.text('submittedBy').notNullable();
    t.text('submittedRole').notNullable();
    t.text('reason');
    t.text('explanation').notNullable();
    t.jsonb('evidenceRefs').notNullable().defaultTo('[]');
    t.boolean('withinWindow').notNullable().defaultTo(true);
    t.text('idempotencyKey').notNullable();
    ts(t, 'at', false);
    t.unique(['idempotencyKey']);
    t.index(['caseId', 'at']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyRedemptionCaseSubmission"
    ADD CONSTRAINT loyaltysubmission_source_check CHECK (source IN (${list(ORIGINS)})),
    ADD CONSTRAINT loyaltysubmission_kind_check CHECK (kind IN (${list(SUBMISSION_KINDS)})),
    ADD CONSTRAINT loyaltysubmission_role_check CHECK ("submittedRole" IN (${list(ROLES)})),
    ADD CONSTRAINT loyaltysubmission_explanation_check CHECK (length(btrim(explanation)) BETWEEN 3 AND 2000),
    ADD CONSTRAINT loyaltysubmission_evidence_check CHECK (jsonb_typeof("evidenceRefs") = 'array' AND jsonb_array_length("evidenceRefs") <= 5)`);
  // A party files one request, dispute or appeal per case; more information can follow any number of times.
  await knex.raw(`CREATE UNIQUE INDEX loyaltysubmission_one_per_party_uq ON "LoyaltyRedemptionCaseSubmission" ("caseId", source, kind)
    WHERE kind IN ('correction_request', 'dispute', 'appeal')`);
  await immutable(knex, 'LoyaltyRedemptionCaseSubmission', 'loyalty_case_submission_guard', 'a submission never changes and is never deleted');

  await knex.schema.createTable('LoyaltyRedemptionCaseNote', (t) => {
    t.text('id').primary();
    t.text('caseId').notNullable().references('id').inTable('LoyaltyRedemptionCase').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('authorId').notNullable();
    t.text('note').notNullable();
    ts(t, 'at', false);
    t.index(['caseId', 'at']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyRedemptionCaseNote" ADD CONSTRAINT loyaltycasenote_note_check CHECK (length(btrim(note)) BETWEEN 3 AND 4000)`);
  await immutable(knex, 'LoyaltyRedemptionCaseNote', 'loyalty_case_note_guard', 'an investigation note never changes and is never deleted');

  await knex.schema.createTable('LoyaltyRedemptionCaseAction', (t) => {
    t.text('id').primary();
    t.text('caseId').notNullable().references('id').inTable('LoyaltyRedemptionCase').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('action').notNullable();
    t.text('actorId').notNullable();
    t.text('actorRole').notNullable();
    t.text('fromStatus');
    t.text('toStatus');
    t.text('outcome');
    t.text('reason');
    t.jsonb('data').notNullable().defaultTo('{}');
    t.text('idempotencyKey');
    ts(t, 'at', false);
    t.unique(['idempotencyKey']);
    t.index(['caseId', 'at']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyRedemptionCaseAction"
    ADD CONSTRAINT loyaltycaseaction_action_check CHECK (action IN (${list(ACTIONS)})),
    ADD CONSTRAINT loyaltycaseaction_role_check CHECK ("actorRole" IN (${list([...ROLES, 'system'])}))`);
  await immutable(knex, 'LoyaltyRedemptionCaseAction', 'loyalty_case_action_guard', 'case history never changes and is never deleted');

  await knex.schema.alterTable('LoyaltyRedemptionCorrection', (t) => {
    t.text('caseId').references('id').inTable('LoyaltyRedemptionCase').onDelete('RESTRICT').onUpdate('CASCADE');
  });
  await knex.raw(`ALTER TABLE "LoyaltyEvent" DROP CONSTRAINT loyaltyevent_entity_check,
    ADD CONSTRAINT loyaltyevent_entity_check CHECK ("entityType" IN (${list(ENTITIES)}))`);
};

exports.down = async function down(knex) {
  const blockers = [
    ...TABLES.map(t => [t, `SELECT count(*)::int AS n FROM "${t}"`]),
    ['LoyaltyRedemptionCorrection (with a case)', 'SELECT count(*)::int AS n FROM "LoyaltyRedemptionCorrection" WHERE "caseId" IS NOT NULL'],
    ['LoyaltyEvent (case entities)', `SELECT count(*)::int AS n FROM "LoyaltyEvent" WHERE "entityType" = 'case'`],
  ];
  for (const [what, sql] of blockers) {
    const n = (await knex.raw(sql)).rows[0].n;
    if (n > 0) throw new Error(`loyalty-redemption-cases down: ${what} has ${n} row(s); rollback fails closed so case history is kept`);
  }
  await knex.raw(`ALTER TABLE "LoyaltyEvent" DROP CONSTRAINT loyaltyevent_entity_check,
    ADD CONSTRAINT loyaltyevent_entity_check CHECK ("entityType" IN (${list(OLD_ENTITIES)}))`);
  await knex.schema.alterTable('LoyaltyRedemptionCorrection', (t) => { t.dropColumn('caseId'); });
  for (const t of TABLES) await knex.schema.dropTable(t);
  for (const f of ['loyalty_case_action_guard', 'loyalty_case_note_guard', 'loyalty_case_submission_guard', 'loyalty_case_guard']) await knex.raw(`DROP FUNCTION IF EXISTS ${f}()`);
};
