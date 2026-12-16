// FitFlex Rewards (internal name: Loyalty) · M1 foundation. Parent repo docs/plans/rewards-m0-assessment-2026-12-16.md;
// owner approval 2026-12-16 (D-R01..D-R16). docs/loyalty-m1-foundation.md describes every table, invariant and transition.
//
// DORMANT: only the admin gym-enablement routes read or write these tables, and only while LOYALTY is on. Nothing here
// touches Checkin, Subscription, Payment, settlement or billing tables: Loyalty READS check-ins in later milestones and
// never writes anything that can grant access or create money.
//
// Ten tables (the M0 blueprint listed seven; the owner's D-R06 / D-R08 / D-R13 and §3.2–3.3 added three, see the doc §3):
//   LoyaltyGymEnablement     admin switch per gym + the member categories FitFlex allows there (current state)
//   LoyaltyCampaign          one programme at one gym; status, inventory total and the committed counter
//   LoyaltyCampaignTerms     versioned, immutable-once-submitted terms (what members join under; D-R13)
//   LoyaltyEnrolment         one row per participation PERIOD (rejoining makes a new row; §3.2)
//   LoyaltyReward            one row per enrolment: the inventory reservation that becomes the reward (D-R08)
//   LoyaltyRewardReview      a review case on a reward (D-R06), with deadline and resolution
//   LoyaltyStampEntry        APPEND-ONLY stamp ledger: earn / reverse / restore / adjust
//   LoyaltyRedemptionAttempt APPEND-ONLY evidence of every code check
//   LoyaltyEvent             APPEND-ONLY history of every state change (enablement, campaign, terms, enrolment, reward,
//                            review): the source for "was this true at the time of the visit?" (§3.2)
//   LoyaltyReconcileRun      record of each reconciliation run (§3.3; the job itself is a later milestone)
//
// Database guarantees (each has a spec in specs/loyalty-schema.specs.mjs):
//   - one live campaign per gym (partial unique index)
//   - one open enrolment per member per campaign; one committed reward per member per campaign (pilot: one reward each)
//   - committedCount is maintained by trigger and can never exceed inventoryTotal (CHECK), so concurrent reservations
//     serialise on the campaign row and the loser is refused
//   - campaign, enrolment, reward and review status changes follow the allowed graphs (trigger); redeemed never returns
//   - submitted terms cannot be edited; ledgers and the event history cannot be updated, deleted or truncated
//   - a stamp earn names exactly one check-in, once per campaign; each positive entry is reversed at most once and each
//     reversal restored at most once
//
// Down refuses while any Loyalty row exists (fail closed): history is never dropped by a rollback.

const CAMPAIGN_STATUSES = ['draft', 'pending_approval', 'scheduled', 'active', 'paused', 'completed', 'cancelled'];
const HOLD_BY = ['owner', 'admin', 'system'];
const TERMS_STATUSES = ['draft', 'pending_approval', 'approved', 'rejected', 'superseded', 'withdrawn'];
const CATEGORIES = ['direct', 'platform_pass', 'sponsored', 'trainer'];
const SOURCES = ['member_qr_by_staff', 'gym_qr_by_member', 'web_gym_qr_by_member', 'owner_manual'];
const ENROLMENT_STATUSES = ['active', 'left', 'removed', 'ended'];
const REWARD_STATUSES = ['reserved', 'issued', 'under_review', 'redeemed', 'released', 'expired', 'voided'];
const COMMITTED = ['reserved', 'issued', 'under_review', 'redeemed'];
const REVIEW_KINDS = ['stamp_reversed_before_redemption', 'stamp_reversed_after_redemption', 'admin_opened'];
const REVIEW_RESOLUTIONS = ['reinstated', 'voided', 'kept', 'no_action'];
const ENTRY_TYPES = ['earn', 'reverse', 'restore', 'adjust'];
const ATTEMPT_OUTCOMES = ['redeemed', 'wrong_gym', 'expired_code', 'expired_reward', 'already_redeemed', 'under_review', 'not_issued', 'not_found', 'rate_limited', 'disabled'];
const EVENT_ENTITIES = ['enablement', 'campaign', 'terms', 'enrolment', 'reward', 'review'];
const RUN_STATUSES = ['running', 'finished', 'failed'];

// Allowed status changes. The same graphs live in src/shared/loyalty-rules.mjs (who may make each move is checked
// there); specs/loyalty-rules.specs.mjs checks the two copies agree.
const CAMPAIGN_MOVES = [
  ['draft', 'pending_approval'], ['draft', 'cancelled'],
  ['pending_approval', 'draft'], ['pending_approval', 'scheduled'], ['pending_approval', 'cancelled'],
  ['scheduled', 'active'], ['scheduled', 'paused'], ['scheduled', 'cancelled'],
  ['active', 'paused'], ['active', 'completed'], ['active', 'cancelled'],
  ['paused', 'active'], ['paused', 'completed'], ['paused', 'cancelled'],
];
const ENROLMENT_MOVES = [['active', 'left'], ['active', 'removed'], ['active', 'ended']];
const REWARD_MOVES = [
  ['reserved', 'issued'], ['reserved', 'released'],
  ['issued', 'redeemed'], ['issued', 'under_review'], ['issued', 'expired'], ['issued', 'voided'],
  ['under_review', 'issued'], ['under_review', 'voided'],
];
const REVIEW_MOVES = [['open', 'resolved']];

const list = values => values.map(v => `'${v}'`).join(', ');
const pairs = moves => moves.map(([a, b]) => `('${a}','${b}')`).join(', ');

const TABLES = ['LoyaltyReconcileRun', 'LoyaltyRedemptionAttempt', 'LoyaltyStampEntry', 'LoyaltyRewardReview', 'LoyaltyReward',
  'LoyaltyEnrolment', 'LoyaltyCampaignTerms', 'LoyaltyCampaign', 'LoyaltyEvent', 'LoyaltyGymEnablement'];
const APPEND_ONLY = ['LoyaltyStampEntry', 'LoyaltyRedemptionAttempt', 'LoyaltyEvent'];

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  const ts = (t, name, nullable = true) => { const c = t.timestamp(name, { precision: 3 }); if (!nullable) c.notNullable(); return c; };
  const stamps = (t) => {
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    ts(t, 'updatedAt', false).defaultTo(knex.fn.now());
  };

  // The daily stamp cap leans on the check-in rule "one live visit per member, gym and EAT day". That index is skipped
  // where old duplicates exist (20261114090000); say so loudly rather than assume it.
  const { rows: uq } = await knex.raw(`SELECT 1 FROM pg_indexes WHERE indexname = 'checkin_one_visit_per_day_uq'`);
  if (!uq.length) console.warn('[migration] loyalty-foundation: checkin_one_visit_per_day_uq is missing; the stamp processor must enforce one stamp per EAT day on its own (it does: loyalty-rules stampDecision with liveEarnDaysOf).');

  await knex.schema.createTable('LoyaltyGymEnablement', (t) => {
    t.text('gymId').primary().references('id').inTable('Gym').onDelete('RESTRICT').onUpdate('CASCADE');
    t.boolean('enabled').notNullable().defaultTo(false);
    // Admin pause of stamp collection at this gym (recorded in LoyaltyEvent; visits while paused never earn).
    t.boolean('stampsEnabled').notNullable().defaultTo(true);
    // The member categories FitFlex allows this gym's campaigns to include (D-R01). A gym can narrow, never widen.
    t.specificType('allowedCategories', 'text[]').notNullable().defaultTo(knex.raw(`ARRAY['direct']::text[]`));
    t.integer('version').notNullable().defaultTo(1);
    t.text('updatedBy').notNullable();
    t.text('reason').notNullable();
    stamps(t);
  });
  await knex.raw(`ALTER TABLE "LoyaltyGymEnablement"
    ADD CONSTRAINT loyaltygymenablement_categories_check CHECK ("allowedCategories" <@ ARRAY[${list(CATEGORIES)}]::text[] AND cardinality("allowedCategories") >= 1),
    ADD CONSTRAINT loyaltygymenablement_no_trainer_check CHECK (NOT ('trainer' = ANY("allowedCategories"))),
    ADD CONSTRAINT loyaltygymenablement_reason_check CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
    ADD CONSTRAINT loyaltygymenablement_version_check CHECK (version >= 1)`);

  await knex.schema.createTable('LoyaltyCampaign', (t) => {
    t.text('id').primary();
    t.text('gymId').notNullable().references('id').inTable('Gym').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('status').notNullable().defaultTo('draft');
    t.text('holdBy');
    t.text('holdReason');
    t.text('endReason');
    ts(t, 'startsAt', false);
    ts(t, 'endsAt', false);
    t.integer('inventoryTotal').notNullable();
    // Rewards in a committed state (reserved, issued, under_review, redeemed). Maintained by trigger; never written by code.
    t.integer('committedCount').notNullable().defaultTo(0);
    t.text('fundedBy').notNullable().defaultTo('partner');
    t.text('createdBy').notNullable();
    t.integer('version').notNullable().defaultTo(1);
    stamps(t);
    t.index(['status', 'startsAt']);
    t.index(['gymId', 'status']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyCampaign"
    ADD CONSTRAINT loyaltycampaign_status_check CHECK (status IN (${list(CAMPAIGN_STATUSES)})),
    ADD CONSTRAINT loyaltycampaign_hold_check CHECK ("holdBy" IS NULL OR "holdBy" IN (${list(HOLD_BY)})),
    ADD CONSTRAINT loyaltycampaign_hold_paused_check CHECK (("holdBy" IS NOT NULL) = (status = 'paused')),
    ADD CONSTRAINT loyaltycampaign_window_check CHECK ("endsAt" > "startsAt"),
    ADD CONSTRAINT loyaltycampaign_inventory_check CHECK ("inventoryTotal" BETWEEN 1 AND 100000),
    ADD CONSTRAINT loyaltycampaign_committed_check CHECK ("committedCount" >= 0 AND "committedCount" <= "inventoryTotal"),
    ADD CONSTRAINT loyaltycampaign_funded_check CHECK ("fundedBy" = 'partner'),
    ADD CONSTRAINT loyaltycampaign_version_check CHECK (version >= 1)`);
  // D-R07: one live campaign per gym, whatever the timing of two requests.
  await knex.raw(`CREATE UNIQUE INDEX loyaltycampaign_one_live_per_gym_uq ON "LoyaltyCampaign" ("gymId")
    WHERE status IN ('pending_approval', 'scheduled', 'active', 'paused')`);

  await knex.schema.createTable('LoyaltyCampaignTerms', (t) => {
    t.text('id').primary();
    t.text('campaignId').notNullable().references('id').inTable('LoyaltyCampaign').onDelete('RESTRICT').onUpdate('CASCADE');
    t.integer('version').notNullable();
    t.text('status').notNullable().defaultTo('draft');
    t.jsonb('name').notNullable();               // { en, sw }
    t.jsonb('description').notNullable();
    t.jsonb('rewardName').notNullable();
    t.jsonb('rewardDescription').notNullable();
    t.jsonb('terms').notNullable();
    t.text('rewardImageUrl');
    t.text('qualifyingActivity').notNullable().defaultTo('gym_visit');
    t.specificType('qualifyingSources', 'text[]').notNullable();
    t.specificType('eligibleCategories', 'text[]').notNullable();
    t.integer('stampsRequired').notNullable();
    t.integer('maxStampsPerDay').notNullable().defaultTo(1);
    t.integer('rewardsPerMember').notNullable().defaultTo(1);
    t.integer('rewardValidityDays').notNullable();
    t.integer('estimatedCostTzs').notNullable();   // a partner's ESTIMATE, for reporting only; never a payable
    t.text('rewardType').notNullable().defaultTo('in_kind');
    t.text('visibility').notNullable().defaultTo('public');
    t.text('createdBy').notNullable();
    ts(t, 'submittedAt');
    t.text('decidedBy');
    ts(t, 'decidedAt');
    t.text('decisionReason');
    stamps(t);
    t.unique(['campaignId', 'version']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyCampaignTerms"
    ADD CONSTRAINT loyaltycampaignterms_status_check CHECK (status IN (${list(TERMS_STATUSES)})),
    ADD CONSTRAINT loyaltycampaignterms_version_check CHECK (version >= 1),
    ADD CONSTRAINT loyaltycampaignterms_activity_check CHECK ("qualifyingActivity" = 'gym_visit'),
    ADD CONSTRAINT loyaltycampaignterms_sources_check CHECK ("qualifyingSources" <@ ARRAY[${list(SOURCES)}]::text[] AND cardinality("qualifyingSources") >= 1),
    ADD CONSTRAINT loyaltycampaignterms_categories_check CHECK ("eligibleCategories" <@ ARRAY[${list(CATEGORIES)}]::text[] AND cardinality("eligibleCategories") >= 1),
    ADD CONSTRAINT loyaltycampaignterms_no_trainer_check CHECK (NOT ('trainer' = ANY("eligibleCategories"))),
    ADD CONSTRAINT loyaltycampaignterms_stamps_check CHECK ("stampsRequired" BETWEEN 2 AND 50),
    ADD CONSTRAINT loyaltycampaignterms_daily_check CHECK ("maxStampsPerDay" = 1),
    ADD CONSTRAINT loyaltycampaignterms_per_member_check CHECK ("rewardsPerMember" = 1),
    ADD CONSTRAINT loyaltycampaignterms_validity_check CHECK ("rewardValidityDays" BETWEEN 1 AND 365),
    ADD CONSTRAINT loyaltycampaignterms_cost_check CHECK ("estimatedCostTzs" BETWEEN 0 AND 10000000),
    ADD CONSTRAINT loyaltycampaignterms_type_check CHECK ("rewardType" = 'in_kind'),
    ADD CONSTRAINT loyaltycampaignterms_visibility_check CHECK (visibility IN ('public', 'members_only')),
    ADD CONSTRAINT loyaltycampaignterms_decided_check CHECK ((status IN ('approved', 'rejected')) <= ("decidedAt" IS NOT NULL AND "decidedBy" IS NOT NULL))`);
  // One version in flight and one approved version at a time per campaign.
  await knex.raw(`CREATE UNIQUE INDEX loyaltycampaignterms_one_open_uq ON "LoyaltyCampaignTerms" ("campaignId") WHERE status IN ('draft', 'pending_approval')`);
  await knex.raw(`CREATE UNIQUE INDEX loyaltycampaignterms_one_approved_uq ON "LoyaltyCampaignTerms" ("campaignId") WHERE status = 'approved'`);

  await knex.schema.createTable('LoyaltyEnrolment', (t) => {
    t.text('id').primary();
    t.text('campaignId').notNullable().references('id').inTable('LoyaltyCampaign').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('userId').references('id').inTable('User').onDelete('SET NULL').onUpdate('CASCADE');
    t.text('termsId').notNullable().references('id').inTable('LoyaltyCampaignTerms').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('status').notNullable().defaultTo('active');
    ts(t, 'joinedAt', false);
    ts(t, 'endedAt');
    t.text('endReason');
    t.text('consentVersion').notNullable();
    stamps(t);
    t.index(['userId', 'status']);
    t.index(['campaignId', 'status']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyEnrolment"
    ADD CONSTRAINT loyaltyenrolment_status_check CHECK (status IN (${list(ENROLMENT_STATUSES)})),
    ADD CONSTRAINT loyaltyenrolment_ended_check CHECK ((status = 'active') = ("endedAt" IS NULL)),
    ADD CONSTRAINT loyaltyenrolment_period_check CHECK ("endedAt" IS NULL OR "endedAt" >= "joinedAt")`);
  await knex.raw(`CREATE UNIQUE INDEX loyaltyenrolment_one_open_uq ON "LoyaltyEnrolment" ("campaignId", "userId") WHERE status = 'active'`);

  await knex.schema.createTable('LoyaltyReward', (t) => {
    t.text('id').primary();
    t.text('campaignId').notNullable().references('id').inTable('LoyaltyCampaign').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('enrolmentId').notNullable().references('id').inTable('LoyaltyEnrolment').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('userId').references('id').inTable('User').onDelete('SET NULL').onUpdate('CASCADE');
    t.text('gymId').notNullable().references('id').inTable('Gym').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('status').notNullable().defaultTo('reserved');
    ts(t, 'reservedAt', false).defaultTo(knex.fn.now());
    ts(t, 'issuedAt');
    ts(t, 'expiresAt');
    t.jsonb('rewardSnapshot');                    // the terms as they were when issued
    ts(t, 'redeemedAt');
    t.text('redeemedBy');
    ts(t, 'releasedAt');
    t.text('releaseReason');
    t.text('voidedBy');
    t.text('voidReason');
    t.text('codeKeyId');
    t.integer('version').notNullable().defaultTo(1);
    stamps(t);
    t.unique(['enrolmentId']);
    t.index(['userId', 'status']);
    t.index(['gymId', 'status']);
    t.index(['status', 'expiresAt']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyReward"
    ADD CONSTRAINT loyaltyreward_status_check CHECK (status IN (${list(REWARD_STATUSES)})),
    ADD CONSTRAINT loyaltyreward_issued_check CHECK ((status IN ('reserved', 'released')) = ("issuedAt" IS NULL)),
    ADD CONSTRAINT loyaltyreward_expiry_check CHECK (("issuedAt" IS NULL) = ("expiresAt" IS NULL) AND ("expiresAt" IS NULL OR "expiresAt" > "issuedAt")),
    ADD CONSTRAINT loyaltyreward_redeemed_check CHECK ((status = 'redeemed') = ("redeemedAt" IS NOT NULL AND "redeemedBy" IS NOT NULL)),
    ADD CONSTRAINT loyaltyreward_released_check CHECK ((status = 'released') = ("releasedAt" IS NOT NULL)),
    ADD CONSTRAINT loyaltyreward_voided_check CHECK ((status = 'voided') = ("voidReason" IS NOT NULL AND "voidedBy" IS NOT NULL))`);
  // Pilot: one reward per member per campaign (D-R08). A released reservation frees the member to join again.
  await knex.raw(`CREATE UNIQUE INDEX loyaltyreward_one_committed_per_member_uq ON "LoyaltyReward" ("campaignId", "userId")
    WHERE status IN (${list(COMMITTED)}) AND "userId" IS NOT NULL`);

  await knex.schema.createTable('LoyaltyRewardReview', (t) => {
    t.text('id').primary();
    t.text('rewardId').notNullable().references('id').inTable('LoyaltyReward').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('kind').notNullable();
    t.text('status').notNullable().defaultTo('open');
    t.text('sourceCheckinId');
    t.text('openedBy').notNullable();             // 'system' or an admin id
    t.text('openReason').notNullable();
    ts(t, 'openedAt', false).defaultTo(knex.fn.now());
    ts(t, 'deadlineAt', false);
    // The reward's expiry when the review opened, so resolution can give back the time the review took (rules: expiryAfterReview).
    ts(t, 'rewardExpiresAtOpen');
    t.text('resolution');
    t.text('resolvedBy');
    ts(t, 'resolvedAt');
    t.text('resolutionReason');
    stamps(t);
    t.index(['status', 'deadlineAt']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyRewardReview"
    ADD CONSTRAINT loyaltyrewardreview_kind_check CHECK (kind IN (${list(REVIEW_KINDS)})),
    ADD CONSTRAINT loyaltyrewardreview_status_check CHECK (status IN ('open', 'resolved')),
    ADD CONSTRAINT loyaltyrewardreview_deadline_check CHECK ("deadlineAt" > "openedAt"),
    ADD CONSTRAINT loyaltyrewardreview_resolution_check CHECK (resolution IS NULL OR resolution IN (${list(REVIEW_RESOLUTIONS)})),
    ADD CONSTRAINT loyaltyrewardreview_resolved_check CHECK ((status = 'resolved') = (resolution IS NOT NULL AND "resolvedBy" IS NOT NULL AND "resolvedAt" IS NOT NULL
      AND length(btrim(coalesce("resolutionReason", ''))) >= 3)),
    ADD CONSTRAINT loyaltyrewardreview_open_reason_check CHECK (length(btrim("openReason")) >= 3)`);
  await knex.raw(`CREATE UNIQUE INDEX loyaltyrewardreview_one_open_uq ON "LoyaltyRewardReview" ("rewardId") WHERE status = 'open'`);

  await knex.schema.createTable('LoyaltyStampEntry', (t) => {
    t.text('id').primary();
    t.text('enrolmentId').notNullable().references('id').inTable('LoyaltyEnrolment').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('campaignId').notNullable().references('id').inTable('LoyaltyCampaign').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('userId').references('id').inTable('User').onDelete('SET NULL').onUpdate('CASCADE');
    t.text('gymId').notNullable();
    t.text('termsId').notNullable().references('id').inTable('LoyaltyCampaignTerms').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('entryType').notNullable();
    t.integer('delta').notNullable();
    // The check-in an earn came from. Not a foreign key: a check-in row is never deleted, and the ledger must not be
    // able to block check-in maintenance; the processor reads it by id.
    t.text('checkinId');
    t.text('businessDate');
    t.text('category');
    t.text('checkinStatusSeen');
    t.text('reversesEntryId').references('id').inTable('LoyaltyStampEntry').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('restoresEntryId').references('id').inTable('LoyaltyStampEntry').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('reason');
    t.text('actorId').notNullable();               // 'system' for the processor, an admin id for adjustments
    t.text('idempotencyKey').notNullable();
    ts(t, 'occurredAt', false);                    // the visit time (or the adjustment time)
    ts(t, 'createdAt', false).defaultTo(knex.fn.now());
    t.unique(['idempotencyKey']);
    t.index(['enrolmentId', 'occurredAt']);
    t.index(['checkinId']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyStampEntry"
    ADD CONSTRAINT loyaltystampentry_type_check CHECK ("entryType" IN (${list(ENTRY_TYPES)})),
    ADD CONSTRAINT loyaltystampentry_delta_check CHECK (
      ("entryType" IN ('earn', 'restore') AND delta = 1) OR ("entryType" = 'reverse' AND delta = -1)
      OR ("entryType" = 'adjust' AND delta <> 0 AND delta BETWEEN -50 AND 50)),
    ADD CONSTRAINT loyaltystampentry_earn_check CHECK ("entryType" <> 'earn' OR ("checkinId" IS NOT NULL AND "businessDate" IS NOT NULL AND category IS NOT NULL)),
    ADD CONSTRAINT loyaltystampentry_adjust_check CHECK ("entryType" <> 'adjust' OR "checkinId" IS NULL),
    ADD CONSTRAINT loyaltystampentry_category_check CHECK (category IS NULL OR category IN (${list(CATEGORIES)})),
    ADD CONSTRAINT loyaltystampentry_reverse_check CHECK (("entryType" = 'reverse') = ("reversesEntryId" IS NOT NULL)),
    ADD CONSTRAINT loyaltystampentry_restore_check CHECK (("entryType" = 'restore') = ("restoresEntryId" IS NOT NULL)),
    ADD CONSTRAINT loyaltystampentry_reason_check CHECK ("entryType" = 'earn' OR length(btrim(coalesce(reason, ''))) >= 3),
    ADD CONSTRAINT loyaltystampentry_adjust_actor_check CHECK ("entryType" <> 'adjust' OR "actorId" <> 'system')`);
  // A check-in earns once per campaign; a positive entry is reversed at most once; a reversal is restored at most once.
  await knex.raw(`CREATE UNIQUE INDEX loyaltystampentry_earn_once_uq ON "LoyaltyStampEntry" ("campaignId", "checkinId") WHERE "entryType" = 'earn'`);
  await knex.raw(`CREATE UNIQUE INDEX loyaltystampentry_reverse_once_uq ON "LoyaltyStampEntry" ("reversesEntryId") WHERE "reversesEntryId" IS NOT NULL`);
  await knex.raw(`CREATE UNIQUE INDEX loyaltystampentry_restore_once_uq ON "LoyaltyStampEntry" ("restoresEntryId") WHERE "restoresEntryId" IS NOT NULL`);

  await knex.schema.createTable('LoyaltyRedemptionAttempt', (t) => {
    t.text('id').primary();
    t.text('rewardId').references('id').inTable('LoyaltyReward').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('gymId').notNullable();
    t.text('staffId').notNullable();
    t.text('outcome').notNullable();
    t.text('idempotencyKey');
    ts(t, 'at', false).defaultTo(knex.fn.now());
    t.unique(['idempotencyKey']);
    t.index(['staffId', 'at']);
    t.index(['gymId', 'at']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyRedemptionAttempt"
    ADD CONSTRAINT loyaltyredemptionattempt_outcome_check CHECK (outcome IN (${list(ATTEMPT_OUTCOMES)})),
    ADD CONSTRAINT loyaltyredemptionattempt_reward_check CHECK (outcome <> 'redeemed' OR "rewardId" IS NOT NULL)`);

  await knex.schema.createTable('LoyaltyEvent', (t) => {
    t.text('id').primary();
    t.text('entityType').notNullable();
    t.text('entityId').notNullable();
    t.text('gymId');
    t.text('campaignId');
    t.text('fromState');
    t.text('toState').notNullable();
    t.text('actorId').notNullable();
    t.text('actorRole').notNullable();
    t.text('reason');
    t.jsonb('data');
    ts(t, 'at', false).defaultTo(knex.fn.now());
    t.index(['entityType', 'entityId', 'at']);
    t.index(['gymId', 'at']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyEvent"
    ADD CONSTRAINT loyaltyevent_entity_check CHECK ("entityType" IN (${list(EVENT_ENTITIES)})),
    ADD CONSTRAINT loyaltyevent_role_check CHECK ("actorRole" IN ('admin', 'owner', 'staff', 'member', 'system'))`);

  await knex.schema.createTable('LoyaltyReconcileRun', (t) => {
    t.text('id').primary();
    t.text('campaignId').references('id').inTable('LoyaltyCampaign').onDelete('RESTRICT').onUpdate('CASCADE');
    t.text('trigger').notNullable();             // 'schedule' | 'admin_replay'
    t.text('requestedBy').notNullable();
    ts(t, 'windowFrom', false);
    ts(t, 'windowTo', false);
    t.text('status').notNullable().defaultTo('running');
    t.jsonb('counts');
    t.text('error');
    ts(t, 'startedAt', false).defaultTo(knex.fn.now());
    ts(t, 'finishedAt');
    t.index(['campaignId', 'startedAt']);
  });
  await knex.raw(`ALTER TABLE "LoyaltyReconcileRun"
    ADD CONSTRAINT loyaltyreconcilerun_trigger_check CHECK ("trigger" IN ('schedule', 'admin_replay')),
    ADD CONSTRAINT loyaltyreconcilerun_status_check CHECK (status IN (${list(RUN_STATUSES)})),
    ADD CONSTRAINT loyaltyreconcilerun_window_check CHECK ("windowTo" >= "windowFrom"),
    ADD CONSTRAINT loyaltyreconcilerun_finished_check CHECK ((status = 'running') = ("finishedAt" IS NULL))`);

  // ── Triggers ──────────────────────────────────────────────────────────────

  // Append-only (the RewardLedgerEntry / PartnerKycEvent pattern). The only update allowed is the anonymising
  // ON DELETE SET NULL of userId when an account is deleted.
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_append_only() RETURNS trigger AS $$
    BEGIN
      -- Nested, not one AND: plpgsql does not short-circuit, and OLD."userId" does not exist on the other tables.
      IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'LoyaltyStampEntry' THEN
        IF (to_jsonb(OLD) ->> 'userId') IS NOT NULL AND (to_jsonb(NEW) ->> 'userId') IS NULL
           AND (to_jsonb(NEW) - 'userId') = (to_jsonb(OLD) - 'userId') THEN
          RETURN NEW;
        END IF;
      END IF;
      RAISE EXCEPTION '% rows are append-only', TG_TABLE_NAME USING ERRCODE = 'P0001';
    END;
  $$ LANGUAGE plpgsql`);
  for (const table of APPEND_ONLY) {
    const slug = table.toLowerCase();
    await knex.raw(`CREATE TRIGGER ${slug}_no_update BEFORE UPDATE OR DELETE ON "${table}" FOR EACH ROW EXECUTE FUNCTION loyalty_append_only()`);
    await knex.raw(`CREATE TRIGGER ${slug}_no_truncate BEFORE TRUNCATE ON "${table}" FOR EACH STATEMENT EXECUTE FUNCTION loyalty_append_only()`);
  }

  // Status graphs. A same-status update (other columns changing) is always allowed.
  const graph = async (table, slug, moves) => {
    await knex.raw(`CREATE OR REPLACE FUNCTION ${slug}_status_guard() RETURNS trigger AS $$
      BEGIN
        IF NEW.status IS DISTINCT FROM OLD.status
           AND (OLD.status, NEW.status) NOT IN (${pairs(moves)}) THEN
          RAISE EXCEPTION '${table}: status % → % is not allowed', OLD.status, NEW.status USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END;
    $$ LANGUAGE plpgsql`);
    await knex.raw(`CREATE TRIGGER ${slug}_status_guard BEFORE UPDATE OF status ON "${table}" FOR EACH ROW EXECUTE FUNCTION ${slug}_status_guard()`);
  };
  await graph('LoyaltyCampaign', 'loyaltycampaign', CAMPAIGN_MOVES);
  await graph('LoyaltyEnrolment', 'loyaltyenrolment', ENROLMENT_MOVES);
  await graph('LoyaltyReward', 'loyaltyreward', REWARD_MOVES);
  await graph('LoyaltyRewardReview', 'loyaltyrewardreview', REVIEW_MOVES);
  // New rows start where the graph starts.
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_insert_status_guard() RETURNS trigger AS $$
    BEGIN
      IF (TG_TABLE_NAME = 'LoyaltyCampaign' AND NEW.status <> 'draft')
         OR (TG_TABLE_NAME = 'LoyaltyEnrolment' AND NEW.status <> 'active')
         OR (TG_TABLE_NAME = 'LoyaltyReward' AND NEW.status <> 'reserved')
         OR (TG_TABLE_NAME = 'LoyaltyRewardReview' AND NEW.status <> 'open')
         OR (TG_TABLE_NAME = 'LoyaltyCampaignTerms' AND NEW.status <> 'draft') THEN
        RAISE EXCEPTION '%: a new row starts as its first status, not %', TG_TABLE_NAME, NEW.status USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  for (const table of ['LoyaltyCampaign', 'LoyaltyEnrolment', 'LoyaltyReward', 'LoyaltyRewardReview', 'LoyaltyCampaignTerms']) {
    await knex.raw(`CREATE TRIGGER ${table.toLowerCase()}_insert_status BEFORE INSERT ON "${table}" FOR EACH ROW EXECUTE FUNCTION loyalty_insert_status_guard()`);
  }

  // Terms: content is frozen once submitted; status moves follow their own graph.
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_terms_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'LoyaltyCampaignTerms: only a draft can be deleted' USING ERRCODE = 'P0001'; END IF;
        RETURN OLD;
      END IF;
      IF OLD.status <> 'draft' AND (to_jsonb(NEW) - ARRAY['status', 'submittedAt', 'decidedBy', 'decidedAt', 'decisionReason', 'updatedAt'])
                                 <> (to_jsonb(OLD) - ARRAY['status', 'submittedAt', 'decidedBy', 'decidedAt', 'decisionReason', 'updatedAt']) THEN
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
  await knex.raw(`CREATE TRIGGER loyaltycampaignterms_guard BEFORE UPDATE OR DELETE ON "LoyaltyCampaignTerms" FOR EACH ROW EXECUTE FUNCTION loyalty_terms_guard()`);

  // The committed counter follows the rewards. Updating the campaign row takes its row lock, so concurrent reservations
  // for one campaign serialise there, and loyaltycampaign_committed_check refuses the one that would overcommit.
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_reward_inventory() RETURNS trigger AS $$
    DECLARE
      was boolean := false;
      now_ boolean := false;
    BEGIN
      IF TG_OP IN ('UPDATE', 'DELETE') THEN was := OLD.status IN (${list(COMMITTED)}); END IF;
      IF TG_OP IN ('INSERT', 'UPDATE') THEN now_ := NEW.status IN (${list(COMMITTED)}); END IF;
      IF TG_OP = 'UPDATE' AND NEW."campaignId" IS DISTINCT FROM OLD."campaignId" THEN
        RAISE EXCEPTION 'LoyaltyReward: a reward cannot move to another campaign' USING ERRCODE = 'P0001';
      END IF;
      IF now_ AND NOT was THEN
        UPDATE "LoyaltyCampaign" SET "committedCount" = "committedCount" + 1 WHERE id = NEW."campaignId";
      ELSIF was AND NOT now_ THEN
        UPDATE "LoyaltyCampaign" SET "committedCount" = "committedCount" - 1 WHERE id = OLD."campaignId";
      END IF;
      IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltyreward_inventory AFTER INSERT OR UPDATE OF status, "campaignId" OR DELETE ON "LoyaltyReward"
    FOR EACH ROW EXECUTE FUNCTION loyalty_reward_inventory()`);
  // Only the inventory trigger may move the counter: a direct write that disagrees with the rewards is refused.
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_committed_guard() RETURNS trigger AS $$
    BEGIN
      IF NEW."committedCount" IS DISTINCT FROM OLD."committedCount" AND pg_trigger_depth() < 2 THEN
        RAISE EXCEPTION 'LoyaltyCampaign.committedCount is maintained by the database' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltycampaign_committed_guard BEFORE UPDATE OF "committedCount" ON "LoyaltyCampaign"
    FOR EACH ROW EXECUTE FUNCTION loyalty_committed_guard()`);
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_committed_insert_guard() RETURNS trigger AS $$
    BEGIN
      IF NEW."committedCount" <> 0 THEN RAISE EXCEPTION 'LoyaltyCampaign.committedCount starts at 0' USING ERRCODE = 'P0001'; END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltycampaign_committed_insert BEFORE INSERT ON "LoyaltyCampaign" FOR EACH ROW EXECUTE FUNCTION loyalty_committed_insert_guard()`);
  // A redeemed reward is history: it is never deleted (DELETE of any non-released reservation is refused).
  await knex.raw(`CREATE OR REPLACE FUNCTION loyalty_reward_no_delete() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'LoyaltyReward rows are never deleted' USING ERRCODE = 'P0001';
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER loyaltyreward_no_delete BEFORE DELETE ON "LoyaltyReward" FOR EACH ROW EXECUTE FUNCTION loyalty_reward_no_delete()`);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  for (const table of TABLES) {
    if (!(await knex.schema.hasTable(table))) continue;
    const { rows } = await knex.raw(`SELECT count(*)::int AS n FROM "${table}"`);
    if (rows[0].n) throw new Error(`loyalty-foundation down fails closed: ${rows[0].n} ${table} row(s) exist; Loyalty history is never dropped by a rollback`);
  }
  for (const table of TABLES) await knex.schema.dropTableIfExists(table);
  for (const fn of ['loyalty_append_only', 'loyaltycampaign_status_guard', 'loyaltyenrolment_status_guard', 'loyaltyreward_status_guard',
    'loyaltyrewardreview_status_guard', 'loyalty_insert_status_guard', 'loyalty_terms_guard', 'loyalty_reward_inventory',
    'loyalty_committed_guard', 'loyalty_committed_insert_guard', 'loyalty_reward_no_delete']) {
    await knex.raw(`DROP FUNCTION IF EXISTS ${fn}()`);
  }
};

// Exported for the specs, which check the database graphs agree with src/shared/loyalty-rules.mjs.
exports.GRAPHS = { CAMPAIGN_MOVES, ENROLMENT_MOVES, REWARD_MOVES, REVIEW_MOVES };
exports.TABLES = TABLES;
