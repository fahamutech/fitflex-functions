// Partner monetisation · P3 Shadow Enforcement and Commercial Intelligence (parent repo
// docs/plans/partner-monetisation-assessment-2026-11-29.md §8C; owner authorisation 2026-11-30).
// Dormant behind PARTNER_PLANS (+ PARTNER_COMMERCIAL for the admin screens). SHADOW ONLY: nothing here can
// charge a partner or refuse a request. The database itself will not store an enforcement rule in "enforce" mode.
//
// 1. Registry: `limitKind` (stock = how many exist, flow = how many per period), `neverGated`, and the entries the
//    D-2 catalogue needs. Capabilities that do not exist are registered `planned`; three P2 entries that turned out
//    to have no partner entry point (promoted placements are run by FitFlex staff) are corrected to `planned`.
// 2. Operational default plans: the "*" (everything) version 1 is replaced by version 2, an EXPLICIT list of every
//    capability partners have today. Same access, no wildcard: a feature registered later is never inherited.
// 3. Proposed commercial plans (Basic / Growth / Pro per partner type): DRAFTS on plans marked `simulation`.
//    They cannot be published or made a default. They exist so impact can be simulated. No prices.
// 4. PartnerEnforcementRule: approved, dated rules by scope. Mode is off or shadow, nothing else.
// 5. PartnerShadowObservation (+ daily totals): what a partner used and what a plan would have said. No payloads,
//    no member data. Idempotent by `dedupeKey`.
// 6. Commercial dates: arrangements may start from registration, verification, activation, commercial launch or a
//    fixed date. PartnerCommercialDate holds an approved activation / commercial start date where the system has
//    no authoritative event. The P2 basis "onboarding" keeps its meaning (the account's registration date) for
//    arrangements already approved; new ones name the date they mean.
//
// Additive. `down` removes only what this migration added and restores version 1 of the default plans.
// Do not run `down` on a database that holds real commercial records.

const list = values => values.map(v => `'${v}'`).join(', ');
const REQUEST_KINDS = [
  'plan_version_publish', 'plan_version_retire', 'plan_retire', 'subscription_grant', 'subscription_extend', 'subscription_cancel',
  'arrangement_create', 'arrangement_end', 'override_grant', 'override_revoke', 'cohort_member_add', 'cohort_member_remove',
  'billing_owner_set', 'launch_date_set', 'feature_change', 'default_plan_set', 'arrangement_amend',
];
const P3_KINDS = ['enforcement_rule_set', 'enforcement_rule_end', 'commercial_date_set'];
const START_BASES = ['fixed', 'onboarding', 'commercial_launch'];
const P3_BASES = ['registration', 'verification', 'activation'];

// [key, partner types, category, type, limitKind, unit, name, description, availability, neverGated, releaseFlag]
const NEW_FEATURES = [
  ['gym.profile', ['gym'], 'presence', 'boolean', null, null, 'Gym profile and discovery', 'The gym\'s listing members find and open.', 'implemented', false, null],
  ['gym.qr_checkin', ['gym'], 'operations', 'boolean', null, null, 'QR check-in', 'Scanning members in and recording visits.', 'implemented', true, null],
  ['gym.settlement_history', ['gym'], 'operations', 'boolean', null, null, 'Settlement and payout history', 'Statements, earnings and payout records.', 'implemented', true, null],
  ['gym.attendance_reports', ['gym'], 'insight', 'boolean', null, null, 'Attendance reporting', 'Visits and check-ins across the owner\'s gyms.', 'implemented', false, null],
  ['gym.engagement_insights', ['gym'], 'insight', 'boolean', null, null, 'Retention insights', 'Members who are active, slipping, at risk or lapsed.', 'implemented', false, null],
  ['gym.gallery_photos', ['gym'], 'capacity', 'limit', 'stock', 'photos', 'Gym photographs', 'Photos on the gym\'s listing. The system holds at most 10 today.', 'implemented', false, null],
  ['gym.message_campaigns', ['gym'], 'capacity', 'limit', 'flow', 'campaigns a month', 'Member message campaigns', 'Campaigns scheduled to members in a calendar month.', 'implemented', false, null],
  ['gym.analytics_advanced', ['gym'], 'insight', 'boolean', null, null, 'Advanced analytics', 'Analytics beyond the attendance dashboard. Not built.', 'planned', false, null],
  ['gym.multi_branch_reporting', ['gym'], 'insight', 'boolean', null, null, 'Multi-branch reporting', 'Reporting designed for several branches. Not built as a separate capability.', 'planned', false, null],
  ['gym.promo_campaigns', ['gym'], 'capacity', 'limit', 'flow', 'campaigns a month', 'Promotional campaigns', 'Promotions a gym runs itself. Not built: promotions are run by FitFlex staff.', 'planned', false, null],
  ['trainer.profile', ['trainer'], 'presence', 'boolean', null, null, 'Trainer profile and discovery', 'The trainer\'s listing members find and open.', 'implemented', false, null],
  ['trainer.settlement_history', ['trainer'], 'operations', 'boolean', null, null, 'Payment and settlement history', 'Earnings, statements and payout records.', 'implemented', true, null],
  ['trainer.schedule', ['trainer'], 'operations', 'boolean', null, null, 'Scheduling', 'The trainer\'s availability and booked sessions.', 'implemented', false, null],
  ['trainer.plan_templates', ['trainer'], 'coaching', 'boolean', null, null, 'Reusable training templates', 'Saved workout plans the trainer assigns again.', 'implemented', false, null],
  ['trainer.client_insights', ['trainer'], 'insight', 'boolean', null, null, 'Advanced client insights', 'Insights beyond the client page. Not built.', 'planned', false, null],
  ['trainer.group_training', ['trainer'], 'coaching', 'boolean', null, null, 'Group training management', 'Managing groups of clients together. Not built.', 'planned', false, null],
  ['trainer.business_analytics', ['trainer'], 'insight', 'boolean', null, null, 'Advanced business analytics', 'Analytics beyond the earnings page. Not built.', 'planned', false, null],
  ['trainer.promo_campaigns', ['trainer'], 'capacity', 'limit', 'flow', 'campaigns a month', 'Promotional allowance', 'Promotions a trainer runs. Not built.', 'planned', false, null],
  ['vendor.storefront', ['vendor'], 'presence', 'boolean', null, null, 'Vendor storefront', 'The vendor\'s products in the shop.', 'implemented', false, null],
  ['vendor.orders', ['vendor'], 'operations', 'boolean', null, null, 'Order management', 'Receiving and fulfilling orders.', 'implemented', true, null],
  ['vendor.settlement_history', ['vendor'], 'operations', 'boolean', null, null, 'Settlement and payout history', 'Statements and payout records.', 'implemented', true, null],
  ['vendor.stock', ['vendor'], 'operations', 'boolean', null, null, 'Inventory', 'Stock levels and adjustments.', 'implemented', false, 'VENDOR_STOCK_LEDGER'],
  ['vendor.promo_allowance', ['vendor'], 'capacity', 'limit', 'flow', 'campaigns a month', 'Enhanced promotional allowance', 'A larger allowance of banners and flash sales. Not built.', 'planned', false, null],
];
// Limits that already existed in the registry: say what they count.
const LIMIT_KINDS = { 'gym.locations': 'stock', 'gym.staff_seats': 'stock', 'trainer.clients': 'stock', 'vendor.products': 'stock', 'vendor.staff_seats': 'stock' };
// Registered in P2 as built; they have no partner entry point (FitFlex staff create and run promotions).
const NOT_PARTNER_FEATURES = ['gym.promotions', 'trainer.promotions', 'vendor.promotions'];

// The D-2 catalogue, for SIMULATION. Only capabilities that exist are listed; planned ones are left out (they cannot be
// offered). Allowances the catalogue leaves open ("configurable", "enhanced") are unlimited here until they are decided.
// Capabilities the catalogue does not place (home photo and logo, gym web page, vendor customers) are put where they
// take nothing away from Basic or sit beside the feature they depend on; see the traceability matrix.
const U = -1;
const SIMULATED = {
  gym: {
    basic: { features: ['gym.profile', 'gym.qr_checkin', 'gym.member_management', 'gym.settlement_history', 'gym.attendance_reports', 'gym.web_page', 'gym.photos'], limits: { 'gym.locations': 1, 'gym.staff_seats': 2, 'gym.gallery_photos': 5 } },
    growth: { add: ['gym.custom_passes', 'gym.member_messaging'], limits: { 'gym.locations': 3, 'gym.staff_seats': 5, 'gym.gallery_photos': 15, 'gym.message_campaigns': U } },
    pro: { add: ['gym.engagement_insights'], limits: { 'gym.locations': 10, 'gym.staff_seats': 15, 'gym.gallery_photos': 30, 'gym.message_campaigns': U } },
  },
  trainer: {
    basic: { features: ['trainer.profile', 'trainer.session_bookings', 'trainer.settlement_history', 'trainer.schedule', 'trainer.photos'], limits: { 'trainer.clients': 5 } },
    growth: { add: ['trainer.plan_builder', 'trainer.plan_templates'], limits: { 'trainer.clients': 25 } },
    pro: { add: [], limits: { 'trainer.clients': 100 } },
  },
  vendor: {
    basic: { features: ['vendor.storefront', 'vendor.orders', 'vendor.settlement_history', 'vendor.stock', 'vendor.photos'], limits: { 'vendor.products': 15, 'vendor.staff_seats': 1 } },
    growth: { add: ['vendor.reports', 'vendor.import', 'vendor.pos_sales', 'vendor.customers', 'vendor.flash_sales', 'vendor.banners'], limits: { 'vendor.products': 100, 'vendor.staff_seats': 5 } },
    pro: { add: ['vendor.purchases', 'vendor.documents'], limits: { 'vendor.products': 500, 'vendor.staff_seats': 15 } },
  },
};
const SIM_NAMES = { basic: 'Basic', growth: 'Growth', pro: 'Pro' };

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  if (await knex.schema.hasTable('PartnerEnforcementRule')) return;
  const now = new Date();

  // ── 1. Registry ────────────────────────────────────────────────────────────
  await knex.schema.alterTable('PartnerFeature', (t) => {
    t.text('limitKind'); // stock | flow (limits only)
    t.boolean('neverGated').notNullable().defaultTo(false);
  });
  await knex.raw(`ALTER TABLE "PartnerFeature" ADD CONSTRAINT partner_feature_limit_kind_ck CHECK (("entitlementType" = 'limit' AND "limitKind" IN ('stock', 'flow')) OR ("entitlementType" = 'boolean' AND "limitKind" IS NULL)) NOT VALID`);
  for (const [key, kind] of Object.entries(LIMIT_KINDS)) await knex('PartnerFeature').where({ key }).update({ limitKind: kind });
  await knex('PartnerFeature').where({ entitlementType: 'limit' }).whereNull('limitKind').update({ limitKind: 'stock' });
  await knex.raw(`ALTER TABLE "PartnerFeature" VALIDATE CONSTRAINT partner_feature_limit_kind_ck`);
  for (const [key, partnerTypes, category, entitlementType, limitKind, unit, nameEn, description, availability, neverGated, releaseFlag] of NEW_FEATURES) {
    const built = availability === 'implemented';
    await knex('PartnerFeature').insert({
      key, partnerTypes, category, entitlementType, limitKind, unit, nameEn, nameSw: `[SW-PENDING] ${nameEn}`, description,
      // What exists is part of what partners have today; what does not exist is never covered by anything.
      defaultAccess: built ? 'included' : 'excluded', defaultLimit: entitlementType === 'limit' ? (built ? -1 : 0) : null,
      availability, neverGated, releaseFlag, status: 'active', createdBy: 'migration',
    }).onConflict('key').ignore();
  }
  await knex('PartnerFeature').whereIn('key', NOT_PARTNER_FEATURES).where({ createdBy: 'migration' })
    .update({ availability: 'planned', defaultAccess: 'excluded', description: 'Promoted placements are created and run by FitFlex staff; a partner has no screen for them. Not a partner capability yet.', updatedBy: 'migration', updatedAt: now });

  // ── 2. Operational default plans: explicit lists in place of "*" ───────────
  await knex.schema.alterTable('PartnerPlan', t => t.text('purpose').notNullable().defaultTo('operational'));
  await knex.raw(`ALTER TABLE "PartnerPlan" ADD CONSTRAINT partner_plan_purpose_ck CHECK (purpose IN ('operational', 'simulation'))`);
  // A simulation plan is never what partners are actually on.
  await knex.raw(`ALTER TABLE "PartnerPlan" ADD CONSTRAINT partner_plan_simulation_not_default_ck CHECK (purpose = 'operational' OR NOT "isDefault")`);
  const registry = await knex('PartnerFeature').where({ status: 'active', availability: 'implemented' });
  for (const partnerType of ['gym', 'trainer', 'vendor']) {
    const planId = `pplan_${partnerType}_free`;
    const versions = await knex('PartnerPlanVersion').where({ planId });
    const v1 = versions.find(v => v.id === `${planId}_v1`);
    // Only the seeded wildcard version is replaced; anything an admin has already published is left alone.
    if (!v1 || versions.length !== 1 || v1.status !== 'approved' || v1.effectiveTo) continue;
    const mine = registry.filter(f => f.partnerTypes.includes(partnerType));
    const entitlements = {
      features: Object.fromEntries(mine.filter(f => f.entitlementType === 'boolean').map(f => [f.key, true]).sort()),
      limits: Object.fromEntries(mine.filter(f => f.entitlementType === 'limit').map(f => [f.key, -1]).sort()),
    };
    await knex('PartnerPlanVersion').where({ id: v1.id }).update({ effectiveTo: now });
    await knex('PartnerPlanVersion').insert({
      id: `${planId}_v2`, planId, version: 2, priceTzs: 0, currency: 'TZS', billingPeriod: null, entitlements: JSON.stringify(entitlements),
      status: 'approved', effectiveFrom: now,
      reason: 'P3: every capability partners have today, listed by name. Same access as version 1; nothing registered later is inherited.',
      createdBy: 'migration', approvedBy: 'owner_authorisation_2026-11-30', approvedAt: now,
    });
  }

  // ── 3. Proposed commercial plans: drafts for simulation only ───────────────
  for (const [partnerType, tiers] of Object.entries(SIMULATED)) {
    let features = [];
    let rank = 100;
    for (const tier of ['basic', 'growth', 'pro']) {
      const spec = tiers[tier];
      features = tier === 'basic' ? [...spec.features] : [...features, ...spec.add];
      const key = `sim_${tier}`;
      if (await knex('PartnerPlan').where({ partnerType, key }).first('id')) continue;
      const planId = `pplan_${partnerType}_${key}`;
      rank += 10;
      await knex('PartnerPlan').insert({ id: planId, key, partnerType, name: `${SIM_NAMES[tier]} (proposal)`, nameSw: `[SW-PENDING] ${SIM_NAMES[tier]} (proposal)`, rank, isDefault: false, status: 'active', purpose: 'simulation' });
      await knex('PartnerPlanVersion').insert({
        id: `${planId}_v1`, planId, version: 1, priceTzs: 0, currency: 'TZS', billingPeriod: null,
        entitlements: JSON.stringify({ features: Object.fromEntries([...features].sort().map(k => [k, true])), limits: spec.limits }),
        status: 'draft', createdBy: 'migration',
        reason: 'D-2 proposal (owner, 2026-11-30). For simulation only: no price, never offered, never enforced.',
      });
    }
  }

  // ── 4. Request kinds, arrangement start bases ──────────────────────────────
  await knex.raw(`ALTER TABLE "PartnerCommercialRequest" DROP CONSTRAINT partner_commercial_request_kind_ck`);
  await knex.raw(`ALTER TABLE "PartnerCommercialRequest" ADD CONSTRAINT partner_commercial_request_kind_ck CHECK (kind IN (${list([...REQUEST_KINDS, ...P3_KINDS])}))`);
  await knex.raw(`ALTER TABLE "PartnerCommercialArrangement" DROP CONSTRAINT partner_commercial_arrangement_basis_ck`);
  await knex.raw(`ALTER TABLE "PartnerCommercialArrangement" ADD CONSTRAINT partner_commercial_arrangement_basis_ck CHECK ("startBasis" IN (${list([...START_BASES, ...P3_BASES])}) AND ("startBasis" <> 'fixed' OR "startsAt" IS NOT NULL))`);

  // ── 5. Enforcement rules: off or shadow, never more ────────────────────────
  await knex.schema.createTable('PartnerEnforcementRule', (t) => {
    t.text('id').primary();
    t.text('scope').notNullable(); // global | partner_type | feature | cohort | account
    t.text('partnerType');
    t.text('featureKey');
    t.text('cohortId').references('id').inTable('PartnerCohort').onDelete('RESTRICT');
    t.text('billingAccountId').references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('mode').notNullable();
    t.timestamp('startsAt', { useTz: true }).notNullable();
    t.timestamp('endsAt', { useTz: true });
    t.text('reason').notNullable();
    t.text('requestId');
    t.text('requestedBy').notNullable();
    t.text('approvedBy').notNullable();
    t.timestamp('approvedAt', { useTz: true }).notNullable();
    t.text('endedBy');
    t.text('endRequestId');
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['scope', 'startsAt'], 'partner_enforcement_rule_scope_idx');
  });
  await knex.raw(`ALTER TABLE "PartnerEnforcementRule" ADD CONSTRAINT partner_enforcement_rule_scope_ck CHECK (scope IN ('global', 'partner_type', 'feature', 'cohort', 'account'))`);
  // P3: the most a rule can ask for is shadow. Live enforcement cannot be stored, whoever asks.
  await knex.raw(`ALTER TABLE "PartnerEnforcementRule" ADD CONSTRAINT partner_enforcement_rule_mode_ck CHECK (mode IN ('off', 'shadow'))`);
  await knex.raw(`ALTER TABLE "PartnerEnforcementRule" ADD CONSTRAINT partner_enforcement_rule_two_people_ck CHECK ("approvedBy" <> "requestedBy")`);
  await knex.raw(`ALTER TABLE "PartnerEnforcementRule" ADD CONSTRAINT partner_enforcement_rule_window_ck CHECK ("endsAt" IS NULL OR "endsAt" > "startsAt")`);
  await knex.raw(`ALTER TABLE "PartnerEnforcementRule" ADD CONSTRAINT partner_enforcement_rule_target_ck CHECK (
    (scope = 'global' AND "partnerType" IS NULL AND "featureKey" IS NULL AND "cohortId" IS NULL AND "billingAccountId" IS NULL)
    OR (scope = 'partner_type' AND "partnerType" IS NOT NULL AND "cohortId" IS NULL AND "billingAccountId" IS NULL)
    OR (scope = 'feature' AND "featureKey" IS NOT NULL AND "cohortId" IS NULL AND "billingAccountId" IS NULL)
    OR (scope = 'cohort' AND "cohortId" IS NOT NULL AND "billingAccountId" IS NULL)
    OR (scope = 'account' AND "billingAccountId" IS NOT NULL AND "cohortId" IS NULL))`);

  // ── 6. Shadow observations ────────────────────────────────────────────────
  await knex.schema.createTable('PartnerShadowObservation', (t) => {
    t.text('id').primary();
    t.timestamp('at', { useTz: true }).notNullable();
    t.date('day').notNullable(); // the day in Africa/Dar_es_Salaam
    t.text('subjectType').notNullable();
    t.text('subjectId').notNullable();
    t.text('partnerType').notNullable();
    t.text('gymId');
    t.text('featureKey').notNullable();
    t.text('kind').notNullable(); // usage | attempt
    t.text('outcome').notNullable();
    t.text('reason');
    t.text('planKey');
    t.integer('planVersion');
    t.integer('quantity');
    t.integer('limitValue');
    t.text('ruleId');
    t.text('mode').notNullable();
    t.text('correlationId');
    t.text('dedupeKey').notNullable().unique({ indexName: 'partner_shadow_observation_dedupe_uq' });
    t.index(['day', 'featureKey'], 'partner_shadow_observation_day_feature_idx');
    t.index(['subjectType', 'subjectId', 'day'], 'partner_shadow_observation_subject_idx');
  });
  await knex.raw(`ALTER TABLE "PartnerShadowObservation" ADD CONSTRAINT partner_shadow_observation_kind_ck CHECK (kind IN ('usage', 'attempt'))`);
  await knex.raw(`ALTER TABLE "PartnerShadowObservation" ADD CONSTRAINT partner_shadow_observation_outcome_ck CHECK (outcome IN ('within_plan', 'would_restrict', 'would_exceed_limit', 'protected', 'never_gated', 'unresolved'))`);
  await knex.raw(`ALTER TABLE "PartnerShadowObservation" ADD CONSTRAINT partner_shadow_observation_mode_ck CHECK (mode IN ('shadow'))`);
  // Totals per partner, feature, outcome and day. Kept after the detailed rows are cleared.
  await knex.schema.createTable('PartnerShadowDaily', (t) => {
    t.date('day').notNullable();
    t.text('subjectType').notNullable();
    t.text('subjectId').notNullable();
    t.text('partnerType').notNullable();
    t.text('featureKey').notNullable();
    t.text('kind').notNullable();
    t.text('outcome').notNullable();
    t.integer('events').notNullable().defaultTo(0);
    t.integer('maxQuantity');
    t.integer('limitValue');
    t.primary(['day', 'subjectType', 'subjectId', 'featureKey', 'kind', 'outcome'], { constraintName: 'partner_shadow_daily_pk' });
    t.index(['featureKey', 'day'], 'partner_shadow_daily_feature_idx');
  });

  // ── 7. Approved commercial dates ──────────────────────────────────────────
  await knex.schema.createTable('PartnerCommercialDate', (t) => {
    t.text('id').primary();
    t.text('subjectType').notNullable();
    t.text('subjectId').notNullable();
    t.text('kind').notNullable(); // activation | commercial_start
    t.timestamp('date', { useTz: true }).notNullable();
    t.text('reason').notNullable();
    t.text('requestId');
    t.text('requestedBy').notNullable();
    t.text('approvedBy').notNullable();
    t.timestamp('approvedAt', { useTz: true }).notNullable();
    t.timestamp('supersededAt', { useTz: true });
    t.index(['subjectType', 'subjectId'], 'partner_commercial_date_subject_idx');
  });
  await knex.raw(`ALTER TABLE "PartnerCommercialDate" ADD CONSTRAINT partner_commercial_date_kind_ck CHECK (kind IN ('activation', 'commercial_start'))`);
  await knex.raw(`ALTER TABLE "PartnerCommercialDate" ADD CONSTRAINT partner_commercial_date_two_people_ck CHECK ("approvedBy" <> "requestedBy")`);
  await knex.raw(`CREATE UNIQUE INDEX partner_commercial_date_current_uq ON "PartnerCommercialDate" ("subjectType", "subjectId", kind) WHERE "supersededAt" IS NULL`);
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  for (const table of ['PartnerCommercialDate', 'PartnerShadowDaily', 'PartnerShadowObservation', 'PartnerEnforcementRule']) await knex.schema.dropTableIfExists(table);
  await knex.raw(`ALTER TABLE "PartnerCommercialArrangement" DROP CONSTRAINT IF EXISTS partner_commercial_arrangement_basis_ck`);
  await knex.raw(`ALTER TABLE "PartnerCommercialArrangement" ADD CONSTRAINT partner_commercial_arrangement_basis_ck CHECK ("startBasis" IN (${list(START_BASES)}) AND ("startBasis" <> 'fixed' OR "startsAt" IS NOT NULL)) NOT VALID`);
  await knex.raw(`ALTER TABLE "PartnerCommercialRequest" DROP CONSTRAINT IF EXISTS partner_commercial_request_kind_ck`);
  await knex.raw(`ALTER TABLE "PartnerCommercialRequest" ADD CONSTRAINT partner_commercial_request_kind_ck CHECK (kind IN (${list([...REQUEST_KINDS, ...P3_KINDS])})) NOT VALID`);
  // The triggers that keep approved versions immutable are lifted for this one step only.
  await knex.raw(`ALTER TABLE "PartnerPlanVersion" DISABLE TRIGGER partner_plan_version_guard_trg`);
  await knex('PartnerPlanVersion').where('planId', 'like', 'pplan_%_sim_%').del();
  await knex('PartnerPlanVersion').whereIn('id', ['pplan_gym_free_v2', 'pplan_trainer_free_v2', 'pplan_vendor_free_v2']).del();
  await knex('PartnerPlanVersion').whereIn('id', ['pplan_gym_free_v1', 'pplan_trainer_free_v1', 'pplan_vendor_free_v1']).update({ effectiveTo: null });
  await knex('PartnerPlan').where({ purpose: 'simulation' }).del();
  // The "a usable default plan must remain" check is deferred to commit; run it now, with version 1 back in force.
  await knex.raw('SET CONSTRAINTS ALL IMMEDIATE');
  await knex.raw(`ALTER TABLE "PartnerPlanVersion" ENABLE TRIGGER partner_plan_version_guard_trg`);
  await knex.raw(`ALTER TABLE "PartnerPlan" DROP CONSTRAINT IF EXISTS partner_plan_simulation_not_default_ck`);
  await knex.raw(`ALTER TABLE "PartnerPlan" DROP CONSTRAINT IF EXISTS partner_plan_purpose_ck`);
  await knex.schema.alterTable('PartnerPlan', t => t.dropColumn('purpose'));
  await knex('PartnerFeature').whereIn('key', NEW_FEATURES.map(f => f[0])).where({ createdBy: 'migration' }).del();
  await knex('PartnerFeature').whereIn('key', NOT_PARTNER_FEATURES).where({ updatedBy: 'migration' }).update({ availability: 'implemented', defaultAccess: 'included', updatedBy: null });
  await knex.raw(`ALTER TABLE "PartnerFeature" DROP CONSTRAINT IF EXISTS partner_feature_limit_kind_ck`);
  await knex.schema.alterTable('PartnerFeature', (t) => { t.dropColumn('limitKind'); t.dropColumn('neverGated'); });
};
