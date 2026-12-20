// FitFlex Rewards (Loyalty) · M5B — eligibility by recent FitFlex Pass visits (D-R37..D-R41), founder review of M5.
// docs/loyalty-m5b-eligibility-expansion.md.
//
//   LoyaltyCampaignTerms  + passVisitsRequired (1..10, default 1), passWindowDays (7, 14, 30, 60 or 90; default 30),
//                           welcomeCredits (0..3, default 0, below the target). Part of the approved terms: a partner
//                           proposes, FitFlex approves (and the platform switch must allow it).
//   LoyaltyEnrolment      + joinedVia ('direct_membership' | 'pass_visits'; null on earlier rows = direct) and joinEvidence:
//                           why the member could join, recorded at joining (D-R42, D-R43 attribution).
//   LoyaltyStampEntry     + via 'welcome_credit' (historical visits credited at joining, D-R41, flag off).
//   LoyaltyReconcileItem  + a member's missing-stamp request always names its campaign (Part A defence in depth).
//
// Existing campaigns keep their behaviour: audiences are the existing eligibleCategories (['direct'] by default), and
// every new column defaults to what M3 already did. Down fails closed while any M5B value is in use.
const VIA_M3 = ['realtime', 'reconcile', 'admin_replay'];
const VIA = [...VIA_M3, 'welcome_credit'];
const WINDOWS = [7, 14, 30, 60, 90];
const list = xs => xs.map(x => (typeof x === 'number' ? x : `'${x}'`)).join(', ');

exports.up = async function up(knex) {
  await knex.schema.alterTable('LoyaltyCampaignTerms', (t) => {
    t.integer('passVisitsRequired').notNullable().defaultTo(1);
    t.integer('passWindowDays').notNullable().defaultTo(30);
    t.integer('welcomeCredits').notNullable().defaultTo(0);
  });
  await knex.raw(`ALTER TABLE "LoyaltyCampaignTerms"
    ADD CONSTRAINT loyaltycampaignterms_pass_visits_check CHECK ("passVisitsRequired" BETWEEN 1 AND 10),
    ADD CONSTRAINT loyaltycampaignterms_pass_window_check CHECK ("passWindowDays" IN (${list(WINDOWS)})),
    ADD CONSTRAINT loyaltycampaignterms_welcome_check CHECK ("welcomeCredits" BETWEEN 0 AND 3 AND "welcomeCredits" < "stampsRequired")`);
  await knex.schema.alterTable('LoyaltyEnrolment', (t) => {
    t.text('joinedVia');
    t.jsonb('joinEvidence');
  });
  await knex.raw(`ALTER TABLE "LoyaltyEnrolment"
    ADD CONSTRAINT loyaltyenrolment_joined_via_check CHECK ("joinedVia" IS NULL OR "joinedVia" IN ('direct_membership', 'pass_visits'))`);
  await knex.raw(`ALTER TABLE "LoyaltyStampEntry" DROP CONSTRAINT loyaltystampentry_via_check,
    ADD CONSTRAINT loyaltystampentry_via_check CHECK (via IS NULL OR via IN (${list(VIA)}))`);
  await knex.raw(`ALTER TABLE "LoyaltyReconcileItem"
    ADD CONSTRAINT loyaltyreconcileitem_member_request_campaign_check CHECK (kind <> 'missing_stamp' OR "campaignId" IS NOT NULL OR (detail->>'source') IS DISTINCT FROM 'member_request')`);
};

exports.down = async function down(knex) {
  const n = async sql => (await knex.raw(sql)).rows[0].n;
  for (const [label, sql] of [
    ['terms with pass or welcome settings', `SELECT count(*)::int AS n FROM "LoyaltyCampaignTerms" WHERE "passVisitsRequired" <> 1 OR "passWindowDays" <> 30 OR "welcomeCredits" <> 0`],
    ['enrolments with a recorded basis', `SELECT count(*)::int AS n FROM "LoyaltyEnrolment" WHERE "joinedVia" IS NOT NULL OR "joinEvidence" IS NOT NULL`],
    ['welcome credits', `SELECT count(*)::int AS n FROM "LoyaltyStampEntry" WHERE via = 'welcome_credit'`],
  ]) {
    const k = await n(sql);
    if (k) throw new Error(`loyalty-visit-eligibility down fails closed: ${k} ${label}; Loyalty history is never dropped by a rollback`);
  }
  await knex.raw('ALTER TABLE "LoyaltyReconcileItem" DROP CONSTRAINT loyaltyreconcileitem_member_request_campaign_check');
  await knex.raw(`ALTER TABLE "LoyaltyStampEntry" DROP CONSTRAINT loyaltystampentry_via_check,
    ADD CONSTRAINT loyaltystampentry_via_check CHECK (via IS NULL OR via IN (${list(VIA_M3)}))`);
  await knex.raw('ALTER TABLE "LoyaltyEnrolment" DROP CONSTRAINT loyaltyenrolment_joined_via_check');
  await knex.schema.alterTable('LoyaltyEnrolment', (t) => { t.dropColumn('joinedVia'); t.dropColumn('joinEvidence'); });
  await knex.raw(`ALTER TABLE "LoyaltyCampaignTerms" DROP CONSTRAINT loyaltycampaignterms_pass_visits_check,
    DROP CONSTRAINT loyaltycampaignterms_pass_window_check, DROP CONSTRAINT loyaltycampaignterms_welcome_check`);
  await knex.schema.alterTable('LoyaltyCampaignTerms', (t) => { t.dropColumn('passVisitsRequired'); t.dropColumn('passWindowDays'); t.dropColumn('welcomeCredits'); });
};

exports.PASS_WINDOWS = WINDOWS;
