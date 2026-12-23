// FitFlex Rewards (internal name Loyalty) · M7-1A — structured partner pause reasons (D-R94).
//
//   LoyaltyCampaign gains holdReasonCategory: why the PARTNER paused (reward_unavailable, equipment_failure,
//     staffing_issue, temporary_closure, configuration_issue, suspected_misuse, other). The free-text explanation stays in
//     holdReason. Only a partner (voluntary, holdBy = owner) pause carries a category: a separate trigger clears it whenever
//     the campaign is not paused by the partner (resume, FitFlex suspension, system restriction, closing), so no older
//     writer has to know about it. The actor, time, gym, campaign and reason of every pause stay in LoyaltyEvent + AuditLog.
//
// Additive. Down refuses while any campaign holds a category (fail closed: pause evidence is kept).

const CATEGORIES = ['reward_unavailable', 'equipment_failure', 'staffing_issue', 'temporary_closure', 'configuration_issue',
  'suspected_misuse', 'other'];
const list = values => values.map(v => `'${v}'`).join(', ');

exports.up = async function up(knex) {
  await knex.schema.alterTable('LoyaltyCampaign', (t) => { t.text('holdReasonCategory'); });
  await knex.raw(`ALTER TABLE "LoyaltyCampaign"
    ADD CONSTRAINT loyaltycampaign_hold_reason_category_check CHECK ("holdReasonCategory" IS NULL OR "holdReasonCategory" IN (${list(CATEGORIES)}))`);
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_campaign_hold_category() RETURNS trigger AS $$
    BEGIN
      IF NEW.status <> 'paused' OR NEW."holdBy" IS DISTINCT FROM 'owner' THEN
        NEW."holdReasonCategory" := NULL;
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltycampaign_hold_category BEFORE INSERT OR UPDATE ON "LoyaltyCampaign"
    FOR EACH ROW EXECUTE FUNCTION loyalty_campaign_hold_category()`);
};

exports.down = async function down(knex) {
  const { n } = (await knex.raw('SELECT count(*)::int AS n FROM "LoyaltyCampaign" WHERE "holdReasonCategory" IS NOT NULL')).rows[0];
  if (n > 0) throw new Error(`loyalty-campaign-pause-reasons down: ${n} campaign(s) hold a pause category; rollback fails closed so pause evidence is kept`);
  await knex.raw('DROP TRIGGER IF EXISTS loyaltycampaign_hold_category ON "LoyaltyCampaign"');
  await knex.raw('DROP FUNCTION IF EXISTS loyalty_campaign_hold_category()');
  await knex.raw('ALTER TABLE "LoyaltyCampaign" DROP CONSTRAINT IF EXISTS loyaltycampaign_hold_reason_category_check');
  await knex.schema.alterTable('LoyaltyCampaign', (t) => { t.dropColumn('holdReasonCategory'); });
};

exports.CATEGORIES = CATEGORIES;
