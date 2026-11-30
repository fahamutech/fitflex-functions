// Partner monetisation · P2 Commercial Management (parent repo docs/plans/partner-monetisation-assessment-2026-11-29.md
// §8B; owner authorisation 2026-11-30). Dormant behind PARTNER_PLANS + PARTNER_COMMERCIAL. Nothing is charged and
// nothing is enforced: these tables record commercial configuration and who approved it.
//
// New tables
//   PartnerFeature                 the registry of capabilities a plan can include (boolean or limit).
//   PartnerCommercialRequest       maker-checker: every commercial change is a request that a DIFFERENT person approves.
//   PartnerSubscriptionEvent       append-only history of commercial state changes.
//   PartnerCohort / …Member        named groups of billing accounts (founding, pilot, …) with dated membership.
//   PartnerCommercialArrangement   approved commercial terms for one account or one cohort.
//   PartnerGymBillingOwner         who is billed for a gym with several owners (separate from the payout owner).
//   PartnerCommercialSetting       dated platform facts arrangements refer to (the commercial launch date).
//
// Changes to P1 tables (additive columns and rules; no data is changed)
//   PartnerPlanVersion   + retiredAt/retiredBy; an approved version is immutable (only retiring it and closing its
//                        period are allowed) and cannot be deleted; approved versions of a plan never overlap.
//   PartnerPlan          a default plan cannot be deleted; every supported partner type always has an active default
//                        plan with an approved version in force and an open-ended one (checked at commit).
//   PartnerSubscription, PartnerEntitlementOverride   + requestId (which approved request made the row).
//
// Test cleanup: on an isolated CI database (name ^fitflex_ci(_…)*$) a session with fitflex.audit_test_bypass = 'on'
// may delete rows these triggers otherwise protect — the rule the AuditLog trigger already uses. Ignored elsewhere.
//
// Additive. `down` removes only what this migration added.

const PARTNER_TYPES = ['gym', 'trainer', 'vendor'];
const SUBJECT_TYPES = ['gym_owner', 'trainer', 'vendor'];
const list = values => values.map(v => `'${v}'`).join(', ');

const REQUEST_KINDS = [
  'plan_version_publish', 'plan_version_retire', 'plan_retire',
  'subscription_grant', 'subscription_extend', 'subscription_cancel',
  'arrangement_create', 'arrangement_end',
  'override_grant', 'override_revoke',
  'cohort_member_add', 'cohort_member_remove',
  'billing_owner_set', 'launch_date_set',
  // Changes that used to be possible alone and now need a second person; and the only way to change a protected commitment.
  'feature_change', 'default_plan_set', 'arrangement_amend',
];
const COHORT_KINDS = ['founding', 'existing', 'pilot', 'early_adopter', 'strategic', 'standard', 'custom'];
const ARRANGEMENT_KINDS = ['plan_grant', 'grandfather', 'feature_grant', 'fee_exemption', 'discount'];
const START_BASES = ['fixed', 'onboarding', 'commercial_launch'];

// Capabilities that exist in the code today (inspected 2026-11-29/30). Every one is included by default, so the
// wildcard default plan and this registry agree: partners keep what they have. `releaseFlag` names the server
// switch the capability itself waits behind, when it has one. Swahili names are placeholders for native review.
// [key, partner types, category, type, unit, English name, description, release flag]
const FEATURES = [
  ['gym.locations', ['gym'], 'capacity', 'limit', 'gyms', 'Gym locations', 'How many gyms one owner account manages.', null],
  ['gym.staff_seats', ['gym'], 'capacity', 'limit', 'staff', 'Gym staff accounts', 'Staff sign-ins an owner can create for their gyms.', null],
  ['gym.member_management', ['gym'], 'operations', 'boolean', null, 'Member management', 'Member lists, invitations and direct memberships.', null],
  ['gym.member_messaging', ['gym'], 'engagement', 'boolean', null, 'Member messaging', 'Messages and campaigns to the gym\'s members.', null],
  ['gym.custom_passes', ['gym'], 'sales', 'boolean', null, 'Custom gym passes', 'Individual, couples and group passes designed by the gym.', 'GYM_CUSTOM_PASSES'],
  ['gym.web_page', ['gym'], 'presence', 'boolean', null, 'Gym web page and QR check-in', 'Public gym page and browser check-in from the gym\'s QR code.', 'WEB_GYM_PROFILE'],
  ['gym.promotions', ['gym'], 'presence', 'boolean', null, 'Promotions', 'Promoted placements for the gym.', null],
  ['gym.photos', ['gym'], 'presence', 'boolean', null, 'Home photo and logo', 'The gym\'s own photo and logo in the app.', 'PARTNER_MEDIA'],
  ['trainer.clients', ['trainer'], 'capacity', 'limit', 'clients', 'Active clients', 'How many clients a trainer works with at once.', null],
  ['trainer.session_bookings', ['trainer'], 'sales', 'boolean', null, 'Session bookings', 'Members book and pay for the trainer\'s sessions.', null],
  ['trainer.plan_builder', ['trainer'], 'coaching', 'boolean', null, 'Training plan builder', 'Training plans the trainer makes for clients.', null],
  ['trainer.promotions', ['trainer'], 'presence', 'boolean', null, 'Promotions', 'Promoted placements for the trainer.', null],
  ['trainer.photos', ['trainer'], 'presence', 'boolean', null, 'Home photo and logo', 'The trainer\'s own photo and logo in the app.', 'PARTNER_MEDIA'],
  ['vendor.products', ['vendor'], 'capacity', 'limit', 'products', 'Products on sale', 'How many products a vendor lists.', null],
  ['vendor.staff_seats', ['vendor'], 'capacity', 'limit', 'staff', 'Vendor staff accounts', 'Staff sign-ins for the vendor\'s business.', null],
  ['vendor.pos_sales', ['vendor'], 'sales', 'boolean', null, 'Counter sales', 'Walk-in sales recorded by the vendor.', 'VENDOR_TOOLS'],
  ['vendor.customers', ['vendor'], 'sales', 'boolean', null, 'Customers and credit', 'Customer records and credit sales.', 'VENDOR_TOOLS'],
  ['vendor.purchases', ['vendor'], 'operations', 'boolean', null, 'Purchases and stock', 'Supplier purchases and stock records.', 'VENDOR_TOOLS'],
  ['vendor.import', ['vendor'], 'operations', 'boolean', null, 'Product import', 'Bulk product import from a file.', 'VENDOR_TOOLS'],
  ['vendor.documents', ['vendor'], 'operations', 'boolean', null, 'Invoices and receipts', 'Documents the vendor issues to buyers.', 'VENDOR_TOOLS'],
  ['vendor.reports', ['vendor'], 'insight', 'boolean', null, 'Business reports', 'Sales, stock and tax reports.', 'VENDOR_TOOLS'],
  ['vendor.flash_sales', ['vendor'], 'presence', 'boolean', null, 'Flash sales', 'Time-limited price cuts in the shop.', 'SHOP_FLASH_SALES'],
  ['vendor.banners', ['vendor'], 'presence', 'boolean', null, 'Shop banners', 'Banner proposals for the shop home.', 'SHOP_BANNERS'],
  ['vendor.promotions', ['vendor'], 'presence', 'boolean', null, 'Promotions', 'Promoted placements for the vendor.', null],
  ['vendor.photos', ['vendor'], 'presence', 'boolean', null, 'Home photo and logo', 'The vendor\'s own photo and logo in the app.', 'PARTNER_MEDIA'],
];

/** @param {import('knex').Knex} knex */
exports.up = async function up(knex) {
  if (await knex.schema.hasTable('PartnerFeature')) return;

  await knex.raw(`CREATE OR REPLACE FUNCTION partner_commercial_ci_bypass() RETURNS boolean AS $$
    SELECT current_setting('fitflex.audit_test_bypass', true) = 'on' AND current_database() ~ '^fitflex_ci(_[A-Za-z0-9]+)*$'
  $$ LANGUAGE sql STABLE`);

  // ── Feature registry ──────────────────────────────────────────────────────
  await knex.schema.createTable('PartnerFeature', (t) => {
    t.text('key').primary();
    t.specificType('partnerTypes', 'text[]').notNullable();
    t.text('category').notNullable();
    t.text('entitlementType').notNullable(); // boolean | limit
    t.text('unit'); // what a limit counts
    t.text('nameEn').notNullable();
    t.text('nameSw');
    t.text('description');
    // What the plan wildcard "*" means for this key: included = covered by it, excluded = must be listed.
    t.text('defaultAccess').notNullable().defaultTo('excluded');
    t.integer('defaultLimit'); // limit features: the value when a plan says nothing (null = 0)
    t.specificType('dependsOn', 'text[]').notNullable().defaultTo('{}');
    t.text('availability').notNullable().defaultTo('planned'); // implemented | planned
    t.text('releaseFlag');
    t.text('status').notNullable().defaultTo('active'); // active | retired
    t.text('createdBy');
    t.text('updatedBy');
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });
  await knex.raw(`ALTER TABLE "PartnerFeature" ADD CONSTRAINT partner_feature_key_ck CHECK (key ~ '^[a-z0-9_.]{1,80}$')`);
  await knex.raw(`ALTER TABLE "PartnerFeature" ADD CONSTRAINT partner_feature_type_ck CHECK ("entitlementType" IN ('boolean', 'limit'))`);
  await knex.raw(`ALTER TABLE "PartnerFeature" ADD CONSTRAINT partner_feature_access_ck CHECK ("defaultAccess" IN ('included', 'excluded'))`);
  await knex.raw(`ALTER TABLE "PartnerFeature" ADD CONSTRAINT partner_feature_availability_ck CHECK (availability IN ('implemented', 'planned'))`);
  await knex.raw(`ALTER TABLE "PartnerFeature" ADD CONSTRAINT partner_feature_status_ck CHECK (status IN ('active', 'retired'))`);
  await knex.raw(`ALTER TABLE "PartnerFeature" ADD CONSTRAINT partner_feature_types_ck CHECK (cardinality("partnerTypes") >= 1 AND "partnerTypes" <@ ARRAY[${list(PARTNER_TYPES)}]::text[])`);
  await knex.raw(`ALTER TABLE "PartnerFeature" ADD CONSTRAINT partner_feature_limit_ck CHECK ("defaultLimit" IS NULL OR ("entitlementType" = 'limit' AND "defaultLimit" >= -1))`);
  for (const [key, partnerTypes, category, entitlementType, unit, nameEn, description, releaseFlag] of FEATURES) {
    await knex('PartnerFeature').insert({
      key, partnerTypes, category, entitlementType, unit, nameEn, nameSw: `[SW-PENDING] ${nameEn}`, description,
      defaultAccess: 'included', defaultLimit: entitlementType === 'limit' ? -1 : null,
      availability: 'implemented', releaseFlag, status: 'active', createdBy: 'migration',
    });
  }

  // ── Plan versions: immutable once approved, never overlapping ─────────────
  await knex.schema.alterTable('PartnerPlanVersion', (t) => {
    t.timestamp('retiredAt', { useTz: true });
    t.text('retiredBy');
  });
  await knex.raw(`ALTER TABLE "PartnerPlanVersion" ADD CONSTRAINT partner_plan_version_window_ck CHECK ("effectiveTo" IS NULL OR "effectiveFrom" IS NULL OR "effectiveTo" > "effectiveFrom")`);
  await knex.raw(`CREATE OR REPLACE FUNCTION partner_plan_version_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF OLD.status = 'draft' OR partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        RAISE EXCEPTION 'partner_plan_version_immutable: an approved plan version is never deleted' USING ERRCODE = 'P0001';
      END IF;
      IF OLD.status <> 'draft' THEN
        IF (to_jsonb(NEW) - 'status' - 'effectiveTo' - 'retiredAt' - 'retiredBy') <> (to_jsonb(OLD) - 'status' - 'effectiveTo' - 'retiredAt' - 'retiredBy')
           OR NEW.status = 'draft' OR (OLD.status = 'retired' AND NEW.status <> 'retired') THEN
          RAISE EXCEPTION 'partner_plan_version_immutable: an approved plan version cannot be changed; make a new version' USING ERRCODE = 'P0001';
        END IF;
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER partner_plan_version_guard_trg BEFORE UPDATE OR DELETE ON "PartnerPlanVersion"
    FOR EACH ROW EXECUTE FUNCTION partner_plan_version_guard()`);
  await knex.raw(`CREATE OR REPLACE FUNCTION partner_plan_version_no_overlap() RETURNS trigger AS $$
    BEGIN
      IF NEW.status = 'approved' AND NEW."effectiveFrom" IS NOT NULL THEN
        -- One writer per plan at a time, so two approvals cannot both pass the check.
        PERFORM 1 FROM "PartnerPlan" WHERE id = NEW."planId" FOR UPDATE;
        IF EXISTS (
          SELECT 1 FROM "PartnerPlanVersion" v
          WHERE v."planId" = NEW."planId" AND v.id <> NEW.id AND v.status = 'approved' AND v."effectiveFrom" IS NOT NULL
            AND tstzrange(v."effectiveFrom", v."effectiveTo") && tstzrange(NEW."effectiveFrom", NEW."effectiveTo")
        ) THEN
          RAISE EXCEPTION 'partner_plan_version_overlap: two approved versions of a plan cannot be in force at the same time' USING ERRCODE = 'P0001';
        END IF;
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER partner_plan_version_no_overlap_trg BEFORE INSERT OR UPDATE ON "PartnerPlanVersion"
    FOR EACH ROW EXECUTE FUNCTION partner_plan_version_no_overlap()`);

  // ── Default plan: always one per supported partner type, always usable ────
  await knex.raw(`CREATE OR REPLACE FUNCTION partner_plan_default_required() RETURNS trigger AS $$
    DECLARE pt text;
    BEGIN
      FOREACH pt IN ARRAY ARRAY[${list(PARTNER_TYPES)}]::text[] LOOP
        IF NOT EXISTS (
          SELECT 1 FROM "PartnerPlan" p
          WHERE p."partnerType" = pt AND p."isDefault" AND p.status = 'active'
            AND EXISTS (SELECT 1 FROM "PartnerPlanVersion" v WHERE v."planId" = p.id AND v.status = 'approved'
                        AND v."effectiveFrom" <= now() AND (v."effectiveTo" IS NULL OR v."effectiveTo" > now()))
            AND EXISTS (SELECT 1 FROM "PartnerPlanVersion" v WHERE v."planId" = p.id AND v.status = 'approved' AND v."effectiveTo" IS NULL)
        ) THEN
          RAISE EXCEPTION 'partner_plan_default_required: partner type % must keep an active default plan with an approved version in force', pt USING ERRCODE = 'P0001';
        END IF;
      END LOOP;
      RETURN NULL;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE CONSTRAINT TRIGGER partner_plan_default_required_trg AFTER UPDATE OR DELETE ON "PartnerPlan"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION partner_plan_default_required()`);
  await knex.raw(`CREATE CONSTRAINT TRIGGER partner_plan_version_default_required_trg AFTER UPDATE OR DELETE ON "PartnerPlanVersion"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION partner_plan_default_required()`);

  // ── Maker-checker requests ────────────────────────────────────────────────
  await knex.schema.createTable('PartnerCommercialRequest', (t) => {
    t.text('id').primary();
    t.text('kind').notNullable();
    t.text('status').notNullable().defaultTo('pending'); // pending | approved | rejected | withdrawn
    // What the request is about, for lists and filters.
    t.text('subjectType');
    t.text('subjectId');
    t.text('targetType');
    t.text('targetId');
    t.jsonb('payload').notNullable();
    t.text('reason').notNullable();
    t.timestamp('effectiveFrom', { useTz: true });
    t.jsonb('warnings').notNullable().defaultTo('[]');
    t.text('requestedBy').notNullable();
    t.timestamp('requestedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.text('decidedBy');
    t.timestamp('decidedAt', { useTz: true });
    t.text('decisionNote');
    t.jsonb('before');
    t.jsonb('after');
    t.index(['status', 'requestedAt'], 'partner_commercial_request_status_idx');
    t.index(['subjectType', 'subjectId'], 'partner_commercial_request_subject_idx');
  });
  await knex.raw(`ALTER TABLE "PartnerCommercialRequest" ADD CONSTRAINT partner_commercial_request_kind_ck CHECK (kind IN (${list(REQUEST_KINDS)}))`);
  await knex.raw(`ALTER TABLE "PartnerCommercialRequest" ADD CONSTRAINT partner_commercial_request_status_ck CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn'))`);
  await knex.raw(`ALTER TABLE "PartnerCommercialRequest" ADD CONSTRAINT partner_commercial_request_reason_ck CHECK (length(btrim(reason)) >= 3)`);
  // Nobody decides their own request; a decided request names who decided it and when.
  await knex.raw(`ALTER TABLE "PartnerCommercialRequest" ADD CONSTRAINT partner_commercial_request_two_people_ck CHECK (status NOT IN ('approved', 'rejected') OR ("decidedBy" IS NOT NULL AND "decidedAt" IS NOT NULL AND "decidedBy" <> "requestedBy"))`);
  await knex.raw(`CREATE OR REPLACE FUNCTION partner_commercial_request_guard() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
        RAISE EXCEPTION 'partner_commercial_request_kept: requests are never deleted' USING ERRCODE = 'P0001';
      END IF;
      IF OLD.status <> 'pending' THEN
        RAISE EXCEPTION 'partner_commercial_request_decided: a decided request cannot be changed' USING ERRCODE = 'P0001';
      END IF;
      IF (to_jsonb(NEW) - 'status' - 'decidedBy' - 'decidedAt' - 'decisionNote' - 'before' - 'after' - 'targetId')
         <> (to_jsonb(OLD) - 'status' - 'decidedBy' - 'decidedAt' - 'decisionNote' - 'before' - 'after' - 'targetId') THEN
        RAISE EXCEPTION 'partner_commercial_request_fixed: what was asked for cannot be changed after it is submitted' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER partner_commercial_request_guard_trg BEFORE UPDATE OR DELETE ON "PartnerCommercialRequest"
    FOR EACH ROW EXECUTE FUNCTION partner_commercial_request_guard()`);

  // ── Append-only commercial history ────────────────────────────────────────
  await knex.schema.createTable('PartnerSubscriptionEvent', (t) => {
    t.text('id').primary();
    t.timestamp('at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.text('kind').notNullable();
    t.text('billingAccountId');
    t.text('subjectType');
    t.text('subjectId');
    t.text('entityType').notNullable();
    t.text('entityId').notNullable();
    t.text('requestId');
    t.text('actor').notNullable();
    t.text('approver');
    t.text('reason');
    t.timestamp('effectiveAt', { useTz: true });
    t.jsonb('before');
    t.jsonb('after');
    t.index(['billingAccountId', 'at'], 'partner_subscription_event_account_idx');
    t.index(['at', 'id'], 'partner_subscription_event_at_idx');
  });
  await knex.raw(`CREATE OR REPLACE FUNCTION partner_subscription_event_append_only() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'DELETE' AND partner_commercial_ci_bypass() THEN RETURN OLD; END IF;
      RAISE EXCEPTION 'PartnerSubscriptionEvent rows are append-only (% refused)', TG_OP USING ERRCODE = 'P0001';
    END;
  $$ LANGUAGE plpgsql`);
  await knex.raw(`CREATE TRIGGER partner_subscription_event_no_change BEFORE UPDATE OR DELETE ON "PartnerSubscriptionEvent"
    FOR EACH ROW EXECUTE FUNCTION partner_subscription_event_append_only()`);
  await knex.raw(`CREATE TRIGGER partner_subscription_event_no_truncate BEFORE TRUNCATE ON "PartnerSubscriptionEvent"
    FOR EACH STATEMENT EXECUTE FUNCTION partner_subscription_event_append_only()`);

  // ── Cohorts ───────────────────────────────────────────────────────────────
  await knex.schema.createTable('PartnerCohort', (t) => {
    t.text('id').primary();
    t.text('key').notNullable().unique({ indexName: 'partner_cohort_key_uq' });
    t.text('name').notNullable();
    t.text('description');
    t.text('kind').notNullable().defaultTo('custom');
    t.specificType('partnerTypes', 'text[]').notNullable();
    // A protected cohort carries commitments made to partners: lowering what it grants is flagged to the approver.
    t.boolean('protected').notNullable().defaultTo(false);
    // Higher wins when two cohorts disagree.
    t.integer('priority').notNullable().defaultTo(0);
    t.text('status').notNullable().defaultTo('active'); // active | retired
    t.text('createdBy');
    t.text('updatedBy');
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });
  await knex.raw(`ALTER TABLE "PartnerCohort" ADD CONSTRAINT partner_cohort_key_ck CHECK (key ~ '^[a-z0-9_]{2,60}$')`);
  await knex.raw(`ALTER TABLE "PartnerCohort" ADD CONSTRAINT partner_cohort_kind_ck CHECK (kind IN (${list(COHORT_KINDS)}))`);
  await knex.raw(`ALTER TABLE "PartnerCohort" ADD CONSTRAINT partner_cohort_status_ck CHECK (status IN ('active', 'retired'))`);
  await knex.raw(`ALTER TABLE "PartnerCohort" ADD CONSTRAINT partner_cohort_types_ck CHECK (cardinality("partnerTypes") >= 1 AND "partnerTypes" <@ ARRAY[${list(PARTNER_TYPES)}]::text[])`);

  await knex.schema.createTable('PartnerCohortMember', (t) => {
    t.text('id').primary();
    t.text('cohortId').notNullable().references('id').inTable('PartnerCohort').onDelete('RESTRICT');
    t.text('billingAccountId').notNullable().references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.timestamp('startsAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('endsAt', { useTz: true });
    t.text('reason');
    t.text('requestId');
    t.text('addedBy');
    t.text('approvedBy');
    t.text('removedBy');
    t.text('removeRequestId');
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['billingAccountId'], 'partner_cohort_member_account_idx');
  });
  await knex.raw(`ALTER TABLE "PartnerCohortMember" ADD CONSTRAINT partner_cohort_member_window_ck CHECK ("endsAt" IS NULL OR "endsAt" >= "startsAt")`);
  // One open membership per cohort and account; ended ones stay as history.
  await knex.raw(`CREATE UNIQUE INDEX partner_cohort_member_open_uq ON "PartnerCohortMember" ("cohortId", "billingAccountId") WHERE "endsAt" IS NULL`);

  // ── Commercial arrangements ───────────────────────────────────────────────
  await knex.schema.createTable('PartnerCommercialArrangement', (t) => {
    t.text('id').primary();
    t.text('scope').notNullable(); // account | cohort
    t.text('billingAccountId').references('id').inTable('PartnerBillingAccount').onDelete('RESTRICT');
    t.text('cohortId').references('id').inTable('PartnerCohort').onDelete('RESTRICT');
    t.text('kind').notNullable();
    t.text('title').notNullable();
    // Structured terms by kind (validated by the service): plan_grant / grandfather { planVersionId };
    // feature_grant { features, limits }; fee_exemption { charges }; discount { percent, charges }.
    t.jsonb('terms').notNullable();
    t.text('startBasis').notNullable().defaultTo('fixed');
    t.timestamp('startsAt', { useTz: true });
    t.integer('startOffsetDays').notNullable().defaultTo(0);
    t.integer('durationDays');
    t.timestamp('endsAt', { useTz: true });
    t.text('agreementRef');
    t.boolean('protected').notNullable().defaultTo(false);
    t.text('status').notNullable().defaultTo('approved'); // approved | ended
    t.text('reason').notNullable();
    t.text('requestId');
    t.text('requestedBy').notNullable();
    t.text('approvedBy').notNullable();
    t.timestamp('approvedAt', { useTz: true }).notNullable();
    t.text('endedBy');
    t.text('endRequestId');
    // An approved amendment ends an arrangement and starts this one in its place; the old row is kept.
    t.text('supersedesId');
    t.text('documentRef');
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['billingAccountId'], 'partner_commercial_arrangement_account_idx');
    t.index(['cohortId'], 'partner_commercial_arrangement_cohort_idx');
  });
  await knex.raw(`ALTER TABLE "PartnerCommercialArrangement" ADD CONSTRAINT partner_commercial_arrangement_scope_ck CHECK ((scope = 'account' AND "billingAccountId" IS NOT NULL AND "cohortId" IS NULL) OR (scope = 'cohort' AND "cohortId" IS NOT NULL AND "billingAccountId" IS NULL))`);
  await knex.raw(`ALTER TABLE "PartnerCommercialArrangement" ADD CONSTRAINT partner_commercial_arrangement_kind_ck CHECK (kind IN (${list(ARRANGEMENT_KINDS)}))`);
  await knex.raw(`ALTER TABLE "PartnerCommercialArrangement" ADD CONSTRAINT partner_commercial_arrangement_basis_ck CHECK ("startBasis" IN (${list(START_BASES)}) AND ("startBasis" <> 'fixed' OR "startsAt" IS NOT NULL))`);
  await knex.raw(`ALTER TABLE "PartnerCommercialArrangement" ADD CONSTRAINT partner_commercial_arrangement_status_ck CHECK (status IN ('approved', 'ended'))`);
  await knex.raw(`ALTER TABLE "PartnerCommercialArrangement" ADD CONSTRAINT partner_commercial_arrangement_duration_ck CHECK (("durationDays" IS NULL OR "durationDays" > 0) AND "startOffsetDays" >= 0)`);
  await knex.raw(`ALTER TABLE "PartnerCommercialArrangement" ADD CONSTRAINT partner_commercial_arrangement_two_people_ck CHECK ("approvedBy" <> "requestedBy")`);

  // ── Gym billing owner (separate from the payout owner) ────────────────────
  await knex.schema.createTable('PartnerGymBillingOwner', (t) => {
    t.text('id').primary();
    t.text('gymId').notNullable();
    t.text('ownerUserId').notNullable();
    t.timestamp('startsAt', { useTz: true }).notNullable();
    t.timestamp('endsAt', { useTz: true });
    t.text('reason').notNullable();
    t.text('requestId');
    t.text('requestedBy').notNullable();
    t.text('approvedBy').notNullable();
    t.timestamp('createdAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['gymId', 'startsAt'], 'partner_gym_billing_owner_gym_idx');
  });
  await knex.raw(`ALTER TABLE "PartnerGymBillingOwner" ADD CONSTRAINT partner_gym_billing_owner_window_ck CHECK ("endsAt" IS NULL OR "endsAt" > "startsAt")`);
  await knex.raw(`ALTER TABLE "PartnerGymBillingOwner" ADD CONSTRAINT partner_gym_billing_owner_two_people_ck CHECK ("approvedBy" <> "requestedBy")`);
  await knex.raw(`CREATE UNIQUE INDEX partner_gym_billing_owner_open_uq ON "PartnerGymBillingOwner" ("gymId") WHERE "endsAt" IS NULL`);

  // ── Dated platform facts ──────────────────────────────────────────────────
  await knex.schema.createTable('PartnerCommercialSetting', (t) => {
    t.text('key').primary();
    t.jsonb('value');
    t.text('requestId');
    t.text('updatedBy');
    t.text('approvedBy');
    t.timestamp('updatedAt', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });
  // Not set: FitFlex has not announced a date on which partner charging starts.
  await knex('PartnerCommercialSetting').insert({ key: 'commercial_launch_date', value: JSON.stringify(null), updatedBy: 'migration' });

  await knex.schema.alterTable('PartnerSubscription', t => t.text('requestId'));
  await knex.schema.alterTable('PartnerEntitlementOverride', t => t.text('requestId'));
  void SUBJECT_TYPES;
};

/** @param {import('knex').Knex} knex */
exports.down = async function down(knex) {
  await knex.raw(`DROP TRIGGER IF EXISTS partner_plan_version_default_required_trg ON "PartnerPlanVersion"`);
  await knex.raw(`DROP TRIGGER IF EXISTS partner_plan_default_required_trg ON "PartnerPlan"`);
  await knex.raw(`DROP TRIGGER IF EXISTS partner_plan_version_no_overlap_trg ON "PartnerPlanVersion"`);
  await knex.raw(`DROP TRIGGER IF EXISTS partner_plan_version_guard_trg ON "PartnerPlanVersion"`);
  for (const table of ['PartnerSubscription', 'PartnerEntitlementOverride']) {
    if (await knex.schema.hasColumn(table, 'requestId')) await knex.schema.alterTable(table, t => t.dropColumn('requestId'));
  }
  await knex.raw(`ALTER TABLE "PartnerPlanVersion" DROP CONSTRAINT IF EXISTS partner_plan_version_window_ck`);
  if (await knex.schema.hasColumn('PartnerPlanVersion', 'retiredAt')) {
    await knex.schema.alterTable('PartnerPlanVersion', (t) => { t.dropColumn('retiredAt'); t.dropColumn('retiredBy'); });
  }
  for (const table of ['PartnerCommercialSetting', 'PartnerGymBillingOwner', 'PartnerCommercialArrangement', 'PartnerCohortMember', 'PartnerCohort', 'PartnerSubscriptionEvent', 'PartnerCommercialRequest', 'PartnerFeature']) {
    await knex.schema.dropTableIfExists(table);
  }
  for (const fn of ['partner_plan_default_required', 'partner_plan_version_no_overlap', 'partner_plan_version_guard', 'partner_commercial_request_guard', 'partner_subscription_event_append_only', 'partner_commercial_ci_bypass']) {
    await knex.raw(`DROP FUNCTION IF EXISTS ${fn}()`);
  }
};
