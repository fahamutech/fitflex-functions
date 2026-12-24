// FitFlex Rewards (internal name Loyalty) · M7-5 defect closure — rejection feedback (D-R129, M75-D5).
//
//   LoyaltyCampaignTerms gains
//     rejectionCategory            why FitFlex sent the terms back (set on rejection only)
//     decisionReasonPartnerFacing  true when decisionReason was written for the gym. New decisions set it. Existing
//                                  rows are marked true only when they were decided after the governance migration
//                                  (20270426090000) ran in THIS database: from then on the reviewer form and the route
//                                  said the reason is shown to the gym. Earlier rows stay NULL (not confirmed), and
//                                  their free text is not shown to the gym.
//   The terms guard lets both be written when FitFlex decides (submitted terms stay frozen otherwise).
//
// Additive. Down refuses while any rejection category is recorded (fail closed: review evidence is kept).

const CATEGORIES = ['information_unclear', 'reward_details', 'eligibility_rules', 'dates_duration', 'stock_or_cost', 'content_or_image', 'policy_compliance', 'other'];
const FREE_BEFORE = ['status', 'submittedAt', 'submittedBy', 'decidedBy', 'decidedAt', 'decisionReason', 'updatedAt',
  'requiredChanges', 'internalNote', 'passExposureAckBy', 'passExposureAckAt', 'passExposureNote', 'passExposureScope'];
const ADDED = ['rejectionCategory', 'decisionReasonPartnerFacing'];
const GOVERNANCE = '20270426090000-loyalty-campaign-governance.cjs';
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
    t.text('rejectionCategory');
    t.boolean('decisionReasonPartnerFacing');
  });
  await knex.raw(`ALTER TABLE "LoyaltyCampaignTerms"
    ADD CONSTRAINT loyaltyterms_rejection_category_check CHECK ("rejectionCategory" IS NULL OR ("rejectionCategory" IN (${list(CATEGORIES)}) AND status = 'rejected'))`);
  await termsGuard(knex, [...FREE_BEFORE, ...ADDED]);
  // Existing decisions made under the "shown to the gym" form: confirmed partner-facing. The guard now allows the column.
  await knex.raw(`UPDATE "LoyaltyCampaignTerms" t SET "decisionReasonPartnerFacing" = true
    FROM knex_migrations m
    WHERE m.name = ? AND t."decisionReason" IS NOT NULL AND t."decidedAt" IS NOT NULL AND t."decidedAt" >= m.migration_time`, [GOVERNANCE]);
};

exports.down = async function down(knex) {
  const { n } = (await knex.raw('SELECT count(*) AS n FROM "LoyaltyCampaignTerms" WHERE "rejectionCategory" IS NOT NULL')).rows[0];
  if (Number(n) > 0) throw new Error(`loyalty-rejection-feedback down: ${n} row(s) hold a rejection category; rollback fails closed so review evidence is kept`);
  await knex.raw('ALTER TABLE "LoyaltyCampaignTerms" DROP CONSTRAINT IF EXISTS loyaltyterms_rejection_category_check');
  await termsGuard(knex, FREE_BEFORE);
  await knex.schema.alterTable('LoyaltyCampaignTerms', (t) => { t.dropColumns(...ADDED); });
};
