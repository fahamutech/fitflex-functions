// Partner monetisation · P1 foundation (parent repo docs/plans/partner-monetisation-assessment-2026-11-29.md,
// owner authorisation 2026-11-29). Dormant behind PARTNER_PLANS.
//
//   PartnerPlan                 a plan for one kind of partner. Plans are data: nothing names "free",
//                               "growth" or "premium". Exactly one plan per partner type is the default,
//                               the one a partner without a subscription resolves to.
//   PartnerPlanVersion          price, period and entitlements of a plan from a date. A change is a new
//                               version; a version is never edited after approval.
//   PartnerBillingAccount       who is billed: (subjectType, subjectId). gym_owner = the owner's User.id,
//                               trainer = the trainer's User.id, vendor = Vendor.id (= the vendor's User.id).
//                               No foreign key to User or Gym on purpose: records outlive an account, and
//                               business-level or branch-level subjects can be added later.
//   PartnerSubscription         a billing account on a plan version. At most one live per account.
//   PartnerEntitlementOverride  an approved, dated exception for one account and one entitlement key.
//
// P1 only reads these tables (plus the seed below). Nothing is charged, nothing is enforced, and no
// existing table is changed. Additive and reversible: `down` drops the five new tables.
//
// The seeded default plan gives every feature and no limit ("*"), so a partner on it can do exactly
// what they can do today. Swahili names are placeholders for native review, not translations.

const PARTNER_TYPES = ['gym', 'trainer', 'vendor'];
const SUBJECT_TYPES = ['gym_owner', 'trainer', 'vendor'];
const SUBSCRIPTION_STATUSES = ['trialing', 'active', 'past_due', 'grace', 'cancelled', 'expired'];
const LIVE_STATUSES = ['trialing', 'active', 'past_due', 'grace'];
const SOURCES = ['self', 'admin', 'comp', 'promo', 'grandfathered'];
const list = values => values.map(v => `'${v}'`).join(', ');

/** Everything partners can do today: every feature on, every limit unlimited. */
const ALL_ACCESS = { features: { '*': true }, limits: { '*': -1 } };

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  if (await knex.schema.hasTable('PartnerPlan')) return;

  await knex.schema.createTable('PartnerPlan', (t) => {
    t.text('id').primary();
    t.text('key').notNullable();
    t.text('partnerType').notNullable();
    t.text('name').notNullable();
    t.text('nameSw');
    // Order for upgrades and downgrades (higher = more).
    t.integer('rank').notNullable().defaultTo(0);
    t.boolean('isDefault').notNullable().defaultTo(false);
    t.text('status').notNullable().defaultTo('active'); // active | retired
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.unique(['partnerType', 'key'], { indexName: 'partner_plan_type_key_uq' });
  });
  await knex.raw(`ALTER TABLE "PartnerPlan" ADD CONSTRAINT partner_plan_type_ck CHECK ("partnerType" IN (${list(PARTNER_TYPES)}))`);
  await knex.raw(`ALTER TABLE "PartnerPlan" ADD CONSTRAINT partner_plan_status_ck CHECK (status IN ('active', 'retired'))`);
  // One default plan per partner type, and it cannot be a retired one.
  await knex.raw(`CREATE UNIQUE INDEX partner_plan_default_uq ON "PartnerPlan" ("partnerType") WHERE "isDefault"`);
  await knex.raw(`ALTER TABLE "PartnerPlan" ADD CONSTRAINT partner_plan_default_active_ck CHECK (NOT "isDefault" OR status = 'active')`);

  await knex.schema.createTable('PartnerPlanVersion', (t) => {
    t.text('id').primary();
    t.text('planId').notNullable().references('id').inTable('PartnerPlan').onDelete('RESTRICT');
    t.integer('version').notNullable();
    t.integer('priceTzs').notNullable().defaultTo(0);
    t.text('currency').notNullable().defaultTo('TZS');
    // null = nothing is charged for this version.
    t.text('billingPeriod');
    t.integer('trialDays').notNullable().defaultTo(0);
    t.integer('graceDays').notNullable().defaultTo(0);
    // { features: { "<key>" | "*": boolean }, limits: { "<key>" | "*": whole number, -1 = unlimited } }
    t.jsonb('entitlements').notNullable();
    t.text('status').notNullable().defaultTo('draft'); // draft | approved | retired
    t.timestamp('effectiveFrom', { useTz: true });
    t.timestamp('effectiveTo', { useTz: true });
    t.text('reason');
    t.text('createdBy');
    t.text('approvedBy');
    t.timestamp('approvedAt', { useTz: true });
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.unique(['planId', 'version'], { indexName: 'partner_plan_version_uq' });
  });
  await knex.raw(`ALTER TABLE "PartnerPlanVersion" ADD CONSTRAINT partner_plan_version_status_ck CHECK (status IN ('draft', 'approved', 'retired'))`);
  await knex.raw(`ALTER TABLE "PartnerPlanVersion" ADD CONSTRAINT partner_plan_version_price_ck CHECK ("priceTzs" >= 0 AND "trialDays" >= 0 AND "graceDays" >= 0)`);
  await knex.raw(`ALTER TABLE "PartnerPlanVersion" ADD CONSTRAINT partner_plan_version_period_ck CHECK ("billingPeriod" IS NULL OR "billingPeriod" IN ('monthly', 'quarterly', 'annual'))`);
  await knex.raw(`ALTER TABLE "PartnerPlanVersion" ADD CONSTRAINT partner_plan_version_approved_ck CHECK (status = 'draft' OR ("approvedBy" IS NOT NULL AND "approvedAt" IS NOT NULL AND "effectiveFrom" IS NOT NULL))`);

  await knex.schema.createTable('PartnerBillingAccount', (t) => {
    t.text('id').primary();
    t.text('subjectType').notNullable();
    t.text('subjectId').notNullable();
    t.text('status').notNullable().defaultTo('active'); // active | closed
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.unique(['subjectType', 'subjectId'], { indexName: 'partner_billing_account_subject_uq' });
  });
  await knex.raw(`ALTER TABLE "PartnerBillingAccount" ADD CONSTRAINT partner_billing_account_subject_ck CHECK ("subjectType" IN (${list(SUBJECT_TYPES)}))`);
  await knex.raw(`ALTER TABLE "PartnerBillingAccount" ADD CONSTRAINT partner_billing_account_status_ck CHECK (status IN ('active', 'closed'))`);

  await knex.schema.createTable('PartnerSubscription', (t) => {
    t.text('id').primary();
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('planVersionId').notNullable().references('id').inTable('PartnerPlanVersion').onDelete('RESTRICT');
    t.text('status').notNullable();
    t.text('source').notNullable().defaultTo('admin');
    t.timestamp('currentPeriodStart', { useTz: true });
    t.timestamp('currentPeriodEnd', { useTz: true });
    t.timestamp('trialEndsAt', { useTz: true });
    t.boolean('cancelAtPeriodEnd').notNullable().defaultTo(false);
    t.timestamp('cancelledAt', { useTz: true });
    t.text('cancelReason');
    // A downgrade or new version that starts with the next period.
    t.text('pendingPlanVersionId').references('id').inTable('PartnerPlanVersion').onDelete('RESTRICT');
    t.text('createdBy');
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['status', 'createdAt'], 'partner_subscription_status_idx');
  });
  await knex.raw(`ALTER TABLE "PartnerSubscription" ADD CONSTRAINT partner_subscription_status_ck CHECK (status IN (${list(SUBSCRIPTION_STATUSES)}))`);
  await knex.raw(`ALTER TABLE "PartnerSubscription" ADD CONSTRAINT partner_subscription_source_ck CHECK (source IN (${list(SOURCES)}))`);
  await knex.raw(`CREATE UNIQUE INDEX partner_subscription_live_uq ON "PartnerSubscription" ("billingAccountId") WHERE status IN (${list(LIVE_STATUSES)})`);

  await knex.schema.createTable('PartnerEntitlementOverride', (t) => {
    t.text('id').primary();
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    // "feature:<key>" or "limit:<key>"
    t.text('key').notNullable();
    t.jsonb('value').notNullable();
    t.text('reason').notNullable();
    t.text('requestedBy').notNullable();
    t.text('approvedBy');
    t.timestamp('approvedAt', { useTz: true });
    t.timestamp('startsAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('expiresAt', { useTz: true });
    t.timestamp('revokedAt', { useTz: true });
    t.text('revokedBy');
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['billingAccountId'], 'partner_entitlement_override_account_idx');
  });
  await knex.raw(`ALTER TABLE "PartnerEntitlementOverride" ADD CONSTRAINT partner_entitlement_override_key_ck CHECK (key ~ '^(feature|limit):[a-z0-9_.]{1,80}$')`);
  // Two people: whoever asks for an exception never approves it.
  await knex.raw(`ALTER TABLE "PartnerEntitlementOverride" ADD CONSTRAINT partner_entitlement_override_two_people_ck CHECK ("approvedBy" IS NULL OR "approvedBy" <> "requestedBy")`);

  const now = new Date();
  for (const partnerType of PARTNER_TYPES) {
    const planId = `pplan_${partnerType}_free`;
    await knex('PartnerPlan').insert({
      id: planId, key: 'free', partnerType, name: 'Free', nameSw: '[SW-PENDING] Free', rank: 0, isDefault: true, status: 'active',
    });
    await knex('PartnerPlanVersion').insert({
      id: `${planId}_v1`, planId, version: 1, priceTzs: 0, currency: 'TZS', billingPeriod: null,
      entitlements: JSON.stringify(ALL_ACCESS), status: 'approved', effectiveFrom: now,
      reason: 'P1 foundation: the default plan keeps everything partners can do today.',
      createdBy: 'migration', approvedBy: 'owner_authorisation_2026-11-29', approvedAt: now,
    });
  }
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists('PartnerEntitlementOverride');
  await knex.schema.dropTableIfExists('PartnerSubscription');
  await knex.schema.dropTableIfExists('PartnerBillingAccount');
  await knex.schema.dropTableIfExists('PartnerPlanVersion');
  await knex.schema.dropTableIfExists('PartnerPlan');
};
