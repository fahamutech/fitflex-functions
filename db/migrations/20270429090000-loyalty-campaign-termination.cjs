// FitFlex Rewards (Loyalty) · M7-1E-2 — emergency termination by two independent FitFlex administrators (D-R106, D-R109).
//
// Additive.
//   LoyaltyCampaignTermination  one proposal per attempt; at most one open (`proposed`) per campaign. The initiator records
//     a structured reason, an explanation and the server-built impact assessment (with its fingerprint and the campaign
//     version it was built on). A second administrator approves or rejects; the initiator may refresh a stale assessment
//     or withdraw. Decided rows never change (trigger); the approver is never the initiator (CHECK; same-person checks
//     across accounts are in the service, from User.personId).
//   LoyaltyCampaign  + terminatedAt, terminationId (set once, together with the move to closing; never changed).
//   LoyaltyCampaignNotice.kind + termination_under_review, campaign_terminated.
// No compensation, cash, replacement reward or payout column exists here, by design (D-R106).
// Down fails closed while any termination row exists.
const STATUSES = ['proposed', 'approved', 'rejected', 'withdrawn'];
const CATEGORIES = ['suspected_fraud', 'safety_compliance', 'partner_breach', 'gym_permanent_closure', 'legal_or_regulatory', 'other'];
const M71E1_KINDS = ['handover_ready', 'handover_returned', 'manager_pause', 'inventory_low', 'inventory_critical', 'inventory_full', 'enrolment_closed'];
const KINDS = [...M71E1_KINDS, 'termination_under_review', 'campaign_terminated'];
const list = v => v.map(x => `'${x}'`).join(', ');

const TERMINATION_GUARD = String.raw`CREATE OR REPLACE FUNCTION loyalty_termination_guard() RETURNS trigger AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'LoyaltyCampaignTermination: termination records are never deleted' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.status <> 'proposed' THEN
      RAISE EXCEPTION 'LoyaltyCampaignTermination: a decided termination is history' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW."campaignId" IS DISTINCT FROM OLD."campaignId" OR NEW."gymId" IS DISTINCT FROM OLD."gymId"
       OR NEW."initiatedBy" IS DISTINCT FROM OLD."initiatedBy" OR NEW."initiatedAt" IS DISTINCT FROM OLD."initiatedAt"
       OR NEW."reasonCategory" IS DISTINCT FROM OLD."reasonCategory" OR NEW.reason IS DISTINCT FROM OLD.reason OR NEW.explanation IS DISTINCT FROM OLD.explanation THEN
      RAISE EXCEPTION 'LoyaltyCampaignTermination: who proposed it, when and why never change' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.status <> 'proposed' AND (NEW."decidedBy" IS NULL OR NEW."decidedAt" IS NULL) THEN
      RAISE EXCEPTION 'LoyaltyCampaignTermination: a decision records who and when' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END;
$$ LANGUAGE plpgsql`;

const CAMPAIGN_GUARD = String.raw`CREATE OR REPLACE FUNCTION loyalty_campaign_termination_guard() RETURNS trigger AS $$
  DECLARE t record;
  BEGIN
    IF OLD."terminatedAt" IS NOT NULL AND (NEW."terminatedAt" IS DISTINCT FROM OLD."terminatedAt" OR NEW."terminationId" IS DISTINCT FROM OLD."terminationId") THEN
      RAISE EXCEPTION 'LoyaltyCampaign: a termination is final' USING ERRCODE = 'P0001';
    END IF;
    IF OLD."terminatedAt" IS NULL AND NEW."terminatedAt" IS NOT NULL THEN
      SELECT status, "campaignId" INTO t FROM "LoyaltyCampaignTermination" WHERE id = NEW."terminationId";
      IF t."campaignId" IS DISTINCT FROM NEW.id OR t.status <> 'approved' OR NEW.status <> 'closing' OR OLD.status NOT IN ('scheduled', 'active', 'paused') THEN
        RAISE EXCEPTION 'LoyaltyCampaign: termination needs an approved termination of this campaign and moves it to closing' USING ERRCODE = 'P0001';
      END IF;
    END IF;
    RETURN NEW;
  END;
$$ LANGUAGE plpgsql`;

exports.up = async function up(knex) {
  const ts = (t, name) => t.timestamp(name, { precision: 3 });
  await knex.schema.createTable('LoyaltyCampaignTermination', (t) => {
    t.text('id').primary();
    t.text('campaignId').notNullable().references('id').inTable('LoyaltyCampaign').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('gymId').notNullable();
    t.text('status').notNullable().defaultTo('proposed');
    t.text('reasonCategory').notNullable();
    t.text('reason').notNullable();
    t.text('explanation').notNullable();
    t.jsonb('impact').notNullable();
    t.text('impactFingerprint').notNullable();
    ts(t, 'impactAt').notNullable();
    t.integer('campaignVersion').notNullable();
    t.integer('refreshCount').notNullable().defaultTo(0);
    t.text('initiatedBy').notNullable();
    ts(t, 'initiatedAt').notNullable();
    t.text('decidedBy');
    ts(t, 'decidedAt');
    t.text('decisionNote');
    t.jsonb('memberOutcome');
    ts(t, 'updatedAt').notNullable();
    t.index(['campaignId', 'initiatedAt']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyCampaignTermination"
    ADD CONSTRAINT loyaltytermination_status_check CHECK (status IN (${list(STATUSES)})),
    ADD CONSTRAINT loyaltytermination_category_check CHECK ("reasonCategory" IN (${list(CATEGORIES)})),
    ADD CONSTRAINT loyaltytermination_reason_check CHECK (length(reason) BETWEEN 3 AND 200 AND length(explanation) BETWEEN 20 AND 2000),
    ADD CONSTRAINT loyaltytermination_second_person_check CHECK ("decidedBy" IS NULL OR "decidedBy" <> "initiatedBy" OR status = 'withdrawn'),
    ADD CONSTRAINT loyaltytermination_outcome_check CHECK ((status = 'approved') = ("memberOutcome" IS NOT NULL))`);
  await knex.raw(`CREATE UNIQUE INDEX loyaltytermination_one_open_uq ON "LoyaltyCampaignTermination" ("campaignId") WHERE status = 'proposed'`);
  await knex.raw(TERMINATION_GUARD);
  await knex.raw('CREATE TRIGGER loyaltytermination_guard BEFORE UPDATE OR DELETE ON "LoyaltyCampaignTermination" FOR EACH ROW EXECUTE FUNCTION loyalty_termination_guard()');
  await knex.schema.alterTable('LoyaltyCampaign', (t) => {
    t.timestamp('terminatedAt', { precision: 3 });
    t.text('terminationId').references('id').inTable('LoyaltyCampaignTermination').onDelete('RESTRICT');
  });
  await knex.raw(`ALTER TABLE "LoyaltyCampaign"
    ADD CONSTRAINT loyaltycampaign_termination_check CHECK (("terminatedAt" IS NULL) = ("terminationId" IS NULL) AND ("terminatedAt" IS NULL OR "endReason" = 'cancelled'))`);
  await knex.raw(CAMPAIGN_GUARD);
  await knex.raw('CREATE TRIGGER loyaltycampaign_termination_guard BEFORE UPDATE ON "LoyaltyCampaign" FOR EACH ROW EXECUTE FUNCTION loyalty_campaign_termination_guard()');
  await knex.raw(`ALTER TABLE "LoyaltyCampaignNotice" DROP CONSTRAINT loyaltynotice_kind_check,
    ADD CONSTRAINT loyaltynotice_kind_check CHECK (kind IN (${list(KINDS)}))`);
};

exports.down = async function down(knex) {
  const { n } = (await knex.raw(`SELECT (SELECT count(*) FROM "LoyaltyCampaignTermination")
    + (SELECT count(*) FROM "LoyaltyCampaignNotice" WHERE kind IN ('termination_under_review', 'campaign_terminated')) AS n`)).rows[0];
  if (Number(n) > 0) throw new Error(`loyalty-campaign-termination down: ${n} row(s) exist; rollback fails closed so the record is kept`);
  await knex.raw(`ALTER TABLE "LoyaltyCampaignNotice" DROP CONSTRAINT loyaltynotice_kind_check,
    ADD CONSTRAINT loyaltynotice_kind_check CHECK (kind IN (${list(M71E1_KINDS)}))`);
  await knex.raw('DROP TRIGGER IF EXISTS loyaltycampaign_termination_guard ON "LoyaltyCampaign"');
  await knex.raw('DROP FUNCTION IF EXISTS loyalty_campaign_termination_guard()');
  await knex.raw('ALTER TABLE "LoyaltyCampaign" DROP CONSTRAINT IF EXISTS loyaltycampaign_termination_check');
  await knex.schema.alterTable('LoyaltyCampaign', (t) => { t.dropColumn('terminationId'); t.dropColumn('terminatedAt'); });
  await knex.raw('DROP TRIGGER IF EXISTS loyaltytermination_guard ON "LoyaltyCampaignTermination"');
  await knex.raw('DROP FUNCTION IF EXISTS loyalty_termination_guard()');
  await knex.schema.dropTable('LoyaltyCampaignTermination');
};

exports.STATUSES = STATUSES;
exports.CATEGORIES = CATEGORIES;
exports.KINDS = KINDS;
