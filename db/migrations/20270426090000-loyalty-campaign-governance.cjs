// FitFlex Rewards (internal name Loyalty) · M7-1B — governance and terms (G2, G8, G11 / D-R101).
//
//   LoyaltyCampaignTerms gains
//     objective            D-R87: optional planning label (no rule reads it); a terms field like the others
//     requiredChanges      G2: partner-visible list of changes FitFlex asks for when rejecting ([{ field?, message }])
//     internalNote         G2: FitFlex-only reviewer note (never in partner or member payloads)
//     passExposureAckBy / passExposureAckAt / passExposureNote / passExposureScope
//                          G11 / D-R101: approval of terms reaching FitFlex Pass visitors records who acknowledged the
//                          possible Pass payout exposure, when, an internal note and what the review covered
//   LoyaltyCampaign gains passExposureReviewedInventory: the inventory the latest exposure review covered. An inventory
//     increase above it needs a renewed FitFlex review (cumulative, so repeated small increases cannot pass it).
//   The terms guard (M2) lets these review columns be written when FitFlex decides (submitted terms stay frozen
//   otherwise). objective is NOT free: it changes only while the terms are a draft, like every other terms field.
//
// Additive. Down refuses while any of the new columns holds a value (fail closed: review evidence is kept).

const OBJECTIVES = ['new_customers', 'retention', 'attendance', 'pass_conversion', 'service_discovery', 'member_loyalty'];
const M2_FREE = ['status', 'submittedAt', 'submittedBy', 'decidedBy', 'decidedAt', 'decisionReason', 'updatedAt'];
const REVIEW_FREE = ['requiredChanges', 'internalNote', 'passExposureAckBy', 'passExposureAckAt', 'passExposureNote', 'passExposureScope'];
const list = values => values.map(v => `'${v}'`).join(', ');
const arr = values => `ARRAY[${list(values)}]`;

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

exports.up = async function up(knex) {
  await knex.schema.alterTable('LoyaltyCampaignTerms', (t) => {
    t.text('objective');
    t.jsonb('requiredChanges');
    t.text('internalNote');
    t.text('passExposureAckBy');
    t.timestamp('passExposureAckAt', { precision: 3 });
    t.text('passExposureNote');
    t.jsonb('passExposureScope');
  });
  await knex.raw(`ALTER TABLE "LoyaltyCampaignTerms"
    ADD CONSTRAINT loyaltyterms_objective_check CHECK (objective IS NULL OR objective IN (${list(OBJECTIVES)})),
    ADD CONSTRAINT loyaltyterms_required_changes_check CHECK ("requiredChanges" IS NULL OR (jsonb_typeof("requiredChanges") = 'array' AND jsonb_array_length("requiredChanges") BETWEEN 1 AND 10)),
    ADD CONSTRAINT loyaltyterms_internal_note_check CHECK ("internalNote" IS NULL OR char_length("internalNote") <= 2000),
    ADD CONSTRAINT loyaltyterms_exposure_note_check CHECK ("passExposureNote" IS NULL OR char_length("passExposureNote") BETWEEN 3 AND 1000),
    ADD CONSTRAINT loyaltyterms_exposure_ack_check CHECK (("passExposureAckBy" IS NULL) = ("passExposureAckAt" IS NULL)
      AND ("passExposureAckBy" IS NULL) = ("passExposureNote" IS NULL) AND ("passExposureAckBy" IS NULL) = ("passExposureScope" IS NULL)
      AND ("passExposureAckBy" IS NULL OR status IN ('approved', 'superseded')))`);
  await knex.schema.alterTable('LoyaltyCampaign', (t) => { t.integer('passExposureReviewedInventory'); });
  await knex.raw(`ALTER TABLE "LoyaltyCampaign"
    ADD CONSTRAINT loyaltycampaign_exposure_inventory_check CHECK ("passExposureReviewedInventory" IS NULL OR "passExposureReviewedInventory" BETWEEN 1 AND 100000)`);
  await termsGuard(knex, [...M2_FREE, ...REVIEW_FREE]);
};

exports.down = async function down(knex) {
  const { n } = (await knex.raw(`SELECT
      (SELECT count(*) FROM "LoyaltyCampaignTerms" WHERE objective IS NOT NULL OR "requiredChanges" IS NOT NULL OR "internalNote" IS NOT NULL OR "passExposureAckBy" IS NOT NULL)
    + (SELECT count(*) FROM "LoyaltyCampaign" WHERE "passExposureReviewedInventory" IS NOT NULL) AS n`)).rows[0];
  if (Number(n) > 0) throw new Error(`loyalty-campaign-governance down: ${n} row(s) hold review or objective data; rollback fails closed so review evidence is kept`);
  await termsGuard(knex, M2_FREE);
  await knex.raw('ALTER TABLE "LoyaltyCampaign" DROP CONSTRAINT IF EXISTS loyaltycampaign_exposure_inventory_check');
  await knex.schema.alterTable('LoyaltyCampaign', (t) => { t.dropColumn('passExposureReviewedInventory'); });
  await knex.raw(`ALTER TABLE "LoyaltyCampaignTerms" DROP CONSTRAINT IF EXISTS loyaltyterms_objective_check,
    DROP CONSTRAINT IF EXISTS loyaltyterms_required_changes_check, DROP CONSTRAINT IF EXISTS loyaltyterms_internal_note_check,
    DROP CONSTRAINT IF EXISTS loyaltyterms_exposure_note_check, DROP CONSTRAINT IF EXISTS loyaltyterms_exposure_ack_check`);
  await knex.schema.alterTable('LoyaltyCampaignTerms', (t) => {
    for (const c of ['objective', 'requiredChanges', 'internalNote', 'passExposureAckBy', 'passExposureAckAt', 'passExposureNote', 'passExposureScope']) t.dropColumn(c);
  });
};

exports.OBJECTIVES = OBJECTIVES;
exports.REVIEW_FREE = REVIEW_FREE;
