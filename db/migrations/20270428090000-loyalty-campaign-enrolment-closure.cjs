// FitFlex Rewards (Loyalty) · M7-1E-1 — controlled enrolment closure (D-R104, D-R105, D-R107, D-R108).
//
// Additive. Existing campaigns are unchanged (every new column is NULL = enrolment open).
//   LoyaltyCampaign       + enrolmentClosedAt / By / CloseCategory / CloseReason / ClosePreview (evidence of what the owner saw)
//   loyalty_campaign_closure_guard (BEFORE UPDATE, alongside the M4 guard, which is not touched):
//     - enrolment is closed only on an active or paused campaign, without changing its status in the same update;
//     - once closed it is never reopened or rewritten (D-R107);
//     - a closed campaign's end date never moves (D-R108) and its inventory is never increased.
//   loyalty_terms_closure_guard (BEFORE INSERT/UPDATE on LoyaltyCampaignTerms): no new terms version and no approval
//     once enrolment is closed, so a revision can never reopen or extend it (withdrawal and rejection stay possible).
//   LoyaltyEnrolmentAttempt.outcome + 'enrolment_closed'; LoyaltyCampaignNotice.kind + 'enrolment_closed'.
// Down fails closed while any campaign has enrolment closed or any row uses the new values.
// D-R110 (founder 2026-12-23): the five proposed values plus temporary_operational_constraints and campaign_objective_achieved.
const CATEGORIES = ['reward_supply_ending', 'budget_limit', 'business_change', 'campaign_review', 'temporary_operational_constraints', 'campaign_objective_achieved', 'other'];
const M3_ATTEMPT_OUTCOMES = ['enrolled', 'capacity_full', 'not_eligible', 'campaign_not_open', 'already_enrolled', 'gym_unavailable', 'disabled',
  'terms_changed', 'already_rewarded', 'membership_required', 'membership_expired', 'category_excluded', 'campaign_paused', 'campaign_expired',
  'programme_unavailable', 'administrative_restriction', 'card_completed'];
const ATTEMPT_OUTCOMES = [...M3_ATTEMPT_OUTCOMES, 'enrolment_closed'];
const M71D_KINDS = ['handover_ready', 'handover_returned', 'manager_pause', 'inventory_low', 'inventory_critical', 'inventory_full'];
const KINDS = [...M71D_KINDS, 'enrolment_closed'];
const list = v => v.map(x => `'${x}'`).join(', ');

const CAMPAIGN_GUARD = String.raw`CREATE OR REPLACE FUNCTION loyalty_campaign_closure_guard() RETURNS trigger AS $$
  BEGIN
    IF OLD."enrolmentClosedAt" IS NULL AND NEW."enrolmentClosedAt" IS NOT NULL THEN
      IF OLD.status NOT IN ('active', 'paused') OR NEW.status IS DISTINCT FROM OLD.status THEN
        RAISE EXCEPTION 'LoyaltyCampaign: enrolment is closed only on a running campaign, on its own' USING ERRCODE = 'P0001';
      END IF;
    END IF;
    IF OLD."enrolmentClosedAt" IS NOT NULL THEN
      IF NEW."enrolmentClosedAt" IS DISTINCT FROM OLD."enrolmentClosedAt" OR NEW."enrolmentClosedBy" IS DISTINCT FROM OLD."enrolmentClosedBy"
         OR NEW."enrolmentCloseCategory" IS DISTINCT FROM OLD."enrolmentCloseCategory" OR NEW."enrolmentCloseReason" IS DISTINCT FROM OLD."enrolmentCloseReason"
         OR NEW."enrolmentClosePreview" IS DISTINCT FROM OLD."enrolmentClosePreview" THEN
        RAISE EXCEPTION 'LoyaltyCampaign: enrolment closure is irreversible and its record never changes' USING ERRCODE = 'P0001';
      END IF;
      IF NEW."endsAt" IS DISTINCT FROM OLD."endsAt" THEN
        RAISE EXCEPTION 'LoyaltyCampaign: the earning end date of a campaign closed to enrolment never changes' USING ERRCODE = 'P0001';
      END IF;
      IF NEW."inventoryTotal" > OLD."inventoryTotal" THEN
        RAISE EXCEPTION 'LoyaltyCampaign: inventory is not increased once enrolment is closed' USING ERRCODE = 'P0001';
      END IF;
    END IF;
    RETURN NEW;
  END;
$$ LANGUAGE plpgsql`;

const TERMS_GUARD = String.raw`CREATE OR REPLACE FUNCTION loyalty_terms_closure_guard() RETURNS trigger AS $$
  DECLARE closed timestamptz;
  BEGIN
    SELECT "enrolmentClosedAt" INTO closed FROM "LoyaltyCampaign" WHERE id = NEW."campaignId";
    IF closed IS NULL THEN RETURN NEW; END IF;
    IF TG_OP = 'INSERT' THEN
      RAISE EXCEPTION 'LoyaltyCampaignTerms: no new terms once enrolment is closed' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.status IN ('draft', 'pending_approval', 'approved') AND NEW.status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'LoyaltyCampaignTerms: terms cannot be submitted or approved once enrolment is closed' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END;
$$ LANGUAGE plpgsql`;

exports.up = async function up(knex) {
  await knex.schema.alterTable('LoyaltyCampaign', (t) => {
    t.timestamp('enrolmentClosedAt', { precision: 3 });
    t.text('enrolmentClosedBy');
    t.text('enrolmentCloseCategory');
    t.text('enrolmentCloseReason');
    t.jsonb('enrolmentClosePreview');
  });
  await knex.raw(`ALTER TABLE "LoyaltyCampaign"
    ADD CONSTRAINT loyaltycampaign_enrolment_closure_check CHECK (("enrolmentClosedAt" IS NULL AND "enrolmentClosedBy" IS NULL AND "enrolmentCloseCategory" IS NULL
      AND "enrolmentCloseReason" IS NULL AND "enrolmentClosePreview" IS NULL)
      OR ("enrolmentClosedAt" IS NOT NULL AND "enrolmentClosedBy" IS NOT NULL AND "enrolmentCloseCategory" IN (${list(CATEGORIES)})
      AND length("enrolmentCloseReason") BETWEEN 3 AND 500))`);
  await knex.raw(CAMPAIGN_GUARD);
  await knex.raw('CREATE TRIGGER loyaltycampaign_closure_guard BEFORE UPDATE ON "LoyaltyCampaign" FOR EACH ROW EXECUTE FUNCTION loyalty_campaign_closure_guard()');
  await knex.raw(TERMS_GUARD);
  await knex.raw('CREATE TRIGGER loyaltyterms_closure_guard BEFORE INSERT OR UPDATE ON "LoyaltyCampaignTerms" FOR EACH ROW EXECUTE FUNCTION loyalty_terms_closure_guard()');
  await knex.raw(`ALTER TABLE "LoyaltyEnrolmentAttempt" DROP CONSTRAINT loyaltyenrolmentattempt_outcome_check,
    ADD CONSTRAINT loyaltyenrolmentattempt_outcome_check CHECK (outcome IN (${list(ATTEMPT_OUTCOMES)}))`);
  await knex.raw(`ALTER TABLE "LoyaltyCampaignNotice" DROP CONSTRAINT loyaltynotice_kind_check,
    ADD CONSTRAINT loyaltynotice_kind_check CHECK (kind IN (${list(KINDS)}))`);
};

exports.down = async function down(knex) {
  const { n } = (await knex.raw(`SELECT (SELECT count(*) FROM "LoyaltyCampaign" WHERE "enrolmentClosedAt" IS NOT NULL)
    + (SELECT count(*) FROM "LoyaltyEnrolmentAttempt" WHERE outcome = 'enrolment_closed')
    + (SELECT count(*) FROM "LoyaltyCampaignNotice" WHERE kind = 'enrolment_closed') AS n`)).rows[0];
  if (Number(n) > 0) throw new Error(`loyalty-campaign-enrolment-closure down: ${n} row(s) record a closure; rollback fails closed so the record is kept`);
  await knex.raw(`ALTER TABLE "LoyaltyCampaignNotice" DROP CONSTRAINT loyaltynotice_kind_check,
    ADD CONSTRAINT loyaltynotice_kind_check CHECK (kind IN (${list(M71D_KINDS)}))`);
  await knex.raw(`ALTER TABLE "LoyaltyEnrolmentAttempt" DROP CONSTRAINT loyaltyenrolmentattempt_outcome_check,
    ADD CONSTRAINT loyaltyenrolmentattempt_outcome_check CHECK (outcome IN (${list(M3_ATTEMPT_OUTCOMES)}))`);
  await knex.raw('DROP TRIGGER IF EXISTS loyaltyterms_closure_guard ON "LoyaltyCampaignTerms"');
  await knex.raw('DROP FUNCTION IF EXISTS loyalty_terms_closure_guard()');
  await knex.raw('DROP TRIGGER IF EXISTS loyaltycampaign_closure_guard ON "LoyaltyCampaign"');
  await knex.raw('DROP FUNCTION IF EXISTS loyalty_campaign_closure_guard()');
  await knex.raw('ALTER TABLE "LoyaltyCampaign" DROP CONSTRAINT IF EXISTS loyaltycampaign_enrolment_closure_check');
  await knex.schema.alterTable('LoyaltyCampaign', (t) => {
    t.dropColumn('enrolmentClosePreview'); t.dropColumn('enrolmentCloseReason'); t.dropColumn('enrolmentCloseCategory');
    t.dropColumn('enrolmentClosedBy'); t.dropColumn('enrolmentClosedAt');
  });
};

exports.CATEGORIES = CATEGORIES;
exports.ATTEMPT_OUTCOMES = ATTEMPT_OUTCOMES;
exports.KINDS = KINDS;
